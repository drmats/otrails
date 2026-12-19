--
-- @license BSD-2-Clause
-- @copyright Mat. 2024-present
--

-- per-tile rendering: three MVT layers
--
--   1. "otrails-track"         -- track lines, [x, y] tile coordinates
--   2. "otrails-track-profile" -- elevation/time profiles, [alt, ts] units
--   3. "otrails-track-start"   -- track start points
--
-- the source geometry is `tile.track_line.line`: a LINESTRING ZM in
-- EPSG:3857 whose points carry 4 coordinates
-- [x (m), y (m), alt (m), timestamp (epoch ms)].
-- alt is the height above the EGM2008 GEOID (the vertical datum of
-- Terrarium terrain tiles), NOT above the ellipsoid -- the conversion
-- (and the projection to 3857) is done once, at derivation time, from
-- the source of truth `track.simple.line` (EPSG:4979).
--
-- CONTRACT (frontend)
-- -------------------
-- both line layers hold one feature per track (feature id = track_id) and
-- the geometry of a feature is a MULTI-line: a list of "parts". a track
-- that leaves the tile + buffer and comes back is split into several
-- parts, so no chord is ever drawn across the tile.
--
--   track[part][i]   = [x, y]      tile coordinates (extent 4096, buffer 128)
--   profile[part][i] = [alt, dt]   fixed-scale encoding (see below)
--
-- the number of parts and the number of points in every part are IDENTICAL
-- in both layers (both are built from the very same rows, in the same
-- aggregate), so track[part][i] <-> profile[part][i].
--
-- "otrails-track-profile" encoding: coordinates are NOT tile coordinates,
-- the whole varint range is used (values may be negative or exceed the
-- extent, which stays 4096 only for formality):
--
--   x  = round(alt_m * 100)             -- 1 unit = 1 centimetre
--   y  = ts_s - base_timestamp          -- 1 unit = 1 second
--
-- decoder:
--
--   alt_m = x / 100
--   ts_s  = base_timestamp + y          -- epoch seconds
--
-- `base_timestamp` (epoch seconds of the first point of the first part) is
-- a feature attribute of the profile layer.
--
-- INVARIANTS (guaranteed by this query)
-- -------------------------------------
--   * timestamps (whole seconds) are STRICTLY increasing along a track, so
--     y is strictly increasing and the profile line never has repeated
--     consecutive points (zero-length segments are invalid in MVT and an
--     encoder may silently drop them, which would break point
--     correspondence). vertices that do not advance the time (duplicates,
--     sub-second sampling, backwards jumps) are discarded at the source.
--   * the track line never has repeated consecutive points either.
--   * every part has at least 2 points.
--
-- PIPELINE
-- --------
--   1. project to tile space (2d ST_Affine keeps Z and M), snap to the
--      integer grid and drop repeated points -- all in C, on the whole
--      geometry, so low zooms collapse before any per-row SQL happens.
--   2. dump the vertices once; enforce the invariants above.
--   3. 4D-aware simplification: three Douglas-Peucker runs on helper
--      lines whose Z carries the vertex index, so the surviving vertices
--      can be identified:
--         xy   : (x, y)                 -- shape of the track
--         alt  : (arc length, altitude) -- shape of the elevation profile
--         time : (arc length, time)     -- speed changes / stops
--      a vertex survives if ANY of the three keeps it. plain 2D
--      simplification would flatten steep straight legs (a glide, a
--      straight climb) and lose their altitude and time resolution.
--   4. clipping by SEGMENTS (bbox of the segment vs. tile + buffer box),
--      consecutive intersecting segments form a "run" = a part.
--
-- why not ST_AsMVTGeom / ST_ClipByBox2D / ST_SimplifyPreserveTopology:
-- the GEOS round-trip drops M whenever an actual clip/transform happens
-- (PostGIS 3.4.1, GEOS 3.9) and ZM lines that leave and re-enter the clip
-- box can fail with "lwcollection_construct: mixed dimension geometries".
-- this pipeline never hands a ZM geometry to GEOS. clipping does not
-- interpolate new points at the box border: a segment that crosses the
-- box is kept whole (renderers clip it), which is also what keeps
-- point i <-> point i trivially true.
--
-- the point layer (track start) only uses 2d geometry, so it may use
-- ST_AsMVTGeom safely.
--
-- KNOWN LIMITATION: a pause (many GPS fixes on the same grid cell)
-- collapses to its FIRST point, so the time spent standing still is
-- absorbed by the next segment (an animation "creeps" through the pause).
-- keeping the last point of the cluster would require a zero-length
-- segment.



-- tile rendering
WITH

-- requested zoom
z (v) AS (VALUES ($<z>)),

-- requested coordinate x
x (v) AS (VALUES ($<x>)),

-- requested coordinate y
y (v) AS (VALUES ($<y>)),

-- tile envelope in web mercator (no margin)
tile_envelope (env) AS (
    SELECT ST_TileEnvelope(
        (SELECT v FROM z),
        (SELECT v FROM x),
        (SELECT v FROM y)
    )
),

-- tunables
--   tol_xy         -- xy simplification tolerance, tile units (extent 4096)
--   tol_time       -- time simplification tolerance, tile units; time is
--                     normalised by the track's average speed, so it reads
--                     "as visually precise as the geometry"
--   alt_min_m      -- altitude tolerance never finer than this (GPS noise)
--   alt_exaggeration -- altitude tolerance grows with zoom-out as
--                     alt_exaggeration * tol_xy * (metres per tile unit)
settings AS (
    SELECT
        6.0::float8 AS tol_xy,
        12.0::float8 AS tol_time,
        2.0::float8 AS alt_min_m,
        2.0::float8 AS alt_exaggeration
),

-- tile geometry constants:
--   k   -- tile units per web mercator unit
--   mpu -- ground metres per tile unit at the tile's latitude
geo AS (
    SELECT
        te.env AS env,
        4096.0 / (ST_XMax(te.env) - ST_XMin(te.env)) AS k,
        (ST_XMax(te.env) - ST_XMin(te.env)) / 4096.0
            * cos(radians(ST_Y(ST_Transform(ST_Centroid(te.env), 4326))))
            AS mpu
    FROM tile_envelope te
),

cfg AS (
    SELECT
        g.env,
        g.k,
        g.mpu,
        st.tol_xy,
        st.tol_time,
        -- altitude tolerance in tile units (altitude is divided by mpu)
        greatest(st.alt_min_m / g.mpu, st.alt_exaggeration * st.tol_xy)
            AS tol_alt
    FROM geo g CROSS JOIN settings st
),

-- tracks intersecting requested coordinate (precomputed)
intersecting_track AS (
    SELECT
        tl.track_id AS id,
        tl.line AS line
    FROM tile.track_line tl
        INNER JOIN tile.track_mvt_intersection ti
            ON tl.track_id = ti.track_id
    WHERE
        ti.z = (SELECT v FROM z) AND
        ti.x = (SELECT v FROM x) AND
        ti.y = (SELECT v FROM y)
),

-- step 1: tile-space lines (ZM kept), snapped to the integer grid, repeated
-- points removed -- all in C. collapsed lines yield NULL and are dropped.
--   tx, ty -- tile coordinates (0..4096, plus 128 buffer)
--   z      -- altitude, metres
--   m      -- timestamp, epoch milliseconds
snapped_track AS (
    SELECT
        it.id AS track_id,
        ST_RemoveRepeatedPoints(
            ST_SnapToGrid(
                ST_Affine(
                    it.line,
                    c.k, 0.0,
                    0.0, -c.k,
                    -ST_XMin(c.env) * c.k,
                    ST_YMax(c.env) * c.k
                ),
                1.0
            )
        ) AS line_tile
    FROM intersecting_track it
        CROSS JOIN cfg c
),

-- step 2a: every vertex once. alt/ts are normalised here:
--   alt  -- metres (NULL -> 0)
--   ts_s -- epoch seconds, rounded (NULL -> 0)
raw_vertices AS (
    SELECT
        st.track_id AS track_id,
        dp.path[1] AS i,
        ST_X(dp.geom) AS tx,
        ST_Y(dp.geom) AS ty,
        coalesce(ST_Z(dp.geom), 0) AS alt,
        round(coalesce(ST_M(dp.geom), 0) / 1000.0)::bigint AS ts_s
    FROM snapped_track st
        CROSS JOIN LATERAL ST_DumpPoints(st.line_tile) AS dp
    WHERE st.line_tile IS NOT NULL
),

-- step 2b: strictly increasing time. a vertex survives iff its second is
-- greater than every second seen before it (kills duplicates, sub-second
-- sampling and backwards jumps)
monotone_vertices AS (
    SELECT q.track_id, q.i, q.tx, q.ty, q.alt, q.ts_s
    FROM (
        SELECT
            rv.*,
            max(rv.ts_s) OVER (
                PARTITION BY rv.track_id
                ORDER BY rv.i
                ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
            ) AS prev_max_ts
        FROM raw_vertices rv
    ) q
    WHERE q.prev_max_ts IS NULL OR q.ts_s > q.prev_max_ts
),

-- step 2c: no repeated consecutive (x, y). done on the survivors of 2b, so
-- it compares real neighbours. (also a safety net in case the C functions
-- above leave a repeat that differs only in z/m)
distinct_vertices AS (
    SELECT q.track_id, q.i, q.tx, q.ty, q.alt, q.ts_s
    FROM (
        SELECT
            mv.*,
            lag(mv.tx) OVER w AS ptx,
            lag(mv.ty) OVER w AS pty
        FROM monotone_vertices mv
        WINDOW w AS (PARTITION BY mv.track_id ORDER BY mv.i)
    ) q
    WHERE
        q.ptx IS NULL OR
        (q.tx, q.ty) IS DISTINCT FROM (q.ptx, q.pty)
),

-- arc length along the track (tile units); strictly increasing because
-- consecutive points are distinct
arc_vertices AS (
    SELECT
        s.track_id, s.i, s.tx, s.ty, s.alt, s.ts_s,
        sum(s.step) OVER (PARTITION BY s.track_id ORDER BY s.i) AS arc
    FROM (
        SELECT
            dv.*,
            coalesce(
                sqrt(
                    (dv.tx - lag(dv.tx) OVER w) ^ 2 +
                    (dv.ty - lag(dv.ty) OVER w) ^ 2
                ),
                0
            ) AS step
        FROM distinct_vertices dv
        WINDOW w AS (PARTITION BY dv.track_id ORDER BY dv.i)
    ) s
),

-- per-track totals, used to normalise time into "distance" units
-- (strictly increasing ts => total_t > 0 whenever there are 2+ vertices)
track_stats AS (
    SELECT
        av.track_id AS track_id,
        max(av.arc) AS total_arc,
        min(av.ts_s) AS t0,
        max(av.ts_s) - min(av.ts_s) AS total_t
    FROM arc_vertices av
    GROUP BY av.track_id
    HAVING count(*) >= 2
),

-- step 3: helper points for three simplifications. the third coordinate
-- (Z) is the vertex index and survives ST_Simplify, which is how the kept
-- vertices are identified afterwards.
--   kind 1: (x, y)
--   kind 2: (arc length, altitude / mpu)               -- altitude profile
--   kind 3: (arc length, time * avg speed in tile units/s) -- speed profile
helper_points AS (
    SELECT
        av.track_id AS track_id,
        av.i AS i,
        h.kind AS kind,
        h.px AS px,
        h.py AS py
    FROM arc_vertices av
        INNER JOIN track_stats tst
            ON tst.track_id = av.track_id
        CROSS JOIN cfg c
        CROSS JOIN LATERAL (
            VALUES
                (1, av.tx, av.ty),
                (2, av.arc, av.alt / c.mpu),
                (3, av.arc,
                    (av.ts_s - tst.t0)::float8 * tst.total_arc / tst.total_t)
        ) AS h (kind, px, py)
),

simplified_helpers AS (
    SELECT
        hp.track_id AS track_id,
        hp.kind AS kind,
        ST_Simplify(
            ST_MakeLine(ST_MakePoint(hp.px, hp.py, hp.i::float8) ORDER BY hp.i),
            CASE hp.kind
                WHEN 1 THEN c.tol_xy
                WHEN 2 THEN c.tol_alt
                ELSE c.tol_time
            END,
            true
        ) AS helper_line
    FROM helper_points hp
        CROSS JOIN cfg c
    GROUP BY hp.track_id, hp.kind, c.tol_xy, c.tol_alt, c.tol_time
),

-- union of vertex indices kept by any of the three simplifications
kept_index AS (
    SELECT DISTINCT
        sh.track_id AS track_id,
        ST_Z(dp.geom)::int AS i
    FROM simplified_helpers sh
        CROSS JOIN LATERAL ST_DumpPoints(sh.helper_line) AS dp
),

-- repeated (x, y) can reappear after simplification (an out-and-back
-- A -> B -> A loses B), so clean once more on the surviving subsequence.
-- time stays strictly increasing (a subsequence of an increasing sequence).
final_vertices AS (
    SELECT q.track_id, q.i, q.tx, q.ty, q.alt, q.ts_s
    FROM (
        SELECT
            av.track_id, av.i, av.tx, av.ty, av.alt, av.ts_s,
            lag(av.tx) OVER w AS ptx,
            lag(av.ty) OVER w AS pty
        FROM arc_vertices av
            INNER JOIN kept_index ki
                ON ki.track_id = av.track_id AND ki.i = av.i
        WINDOW w AS (PARTITION BY av.track_id ORDER BY av.i)
    ) q
    WHERE
        q.ptx IS NULL OR
        (q.tx, q.ty) IS DISTINCT FROM (q.ptx, q.pty)
),

-- step 4: clipping by segments. segment i -> i+1 "intersects" when its
-- bbox overlaps the tile + buffer box (-128..4224 on both axes). this is
-- a superset of the real intersection; the renderer clips the rest.
segment_flags AS (
    SELECT
        q.track_id, q.i, q.tx, q.ty, q.alt, q.ts_s,
        (
            q.ntx IS NOT NULL AND
            least(q.tx, q.ntx) <= 4224 AND
            greatest(q.tx, q.ntx) >= -128 AND
            least(q.ty, q.nty) <= 4224 AND
            greatest(q.ty, q.nty) >= -128
        ) AS seg_in
    FROM (
        SELECT
            fv.*,
            lead(fv.tx) OVER w AS ntx,
            lead(fv.ty) OVER w AS nty
        FROM final_vertices fv
        WINDOW w AS (PARTITION BY fv.track_id ORDER BY fv.i)
    ) q
),

run_flags AS (
    SELECT
        sf.*,
        coalesce(lag(sf.seg_in) OVER w, false) AS prev_seg_in
    FROM segment_flags sf
    WINDOW w AS (PARTITION BY sf.track_id ORDER BY sf.i)
),

-- a run starts at a vertex whose outgoing segment intersects the box while
-- the incoming one does not; run_id is the running count of such starts.
-- vertices that belong to no run (neither segment intersects) are filtered
-- out below.
run_vertices AS (
    SELECT
        rf.*,
        sum((rf.seg_in AND NOT rf.prev_seg_in)::int)
            OVER (PARTITION BY rf.track_id ORDER BY rf.i) AS run_id
    FROM run_flags rf
),

-- base of the relative time axis: first (= earliest) included vertex
track_base AS (
    SELECT
        rv.track_id AS track_id,
        min(rv.ts_s) AS base_ts
    FROM run_vertices rv
    WHERE rv.seg_in OR rv.prev_seg_in
    GROUP BY rv.track_id
),

-- one row per part; BOTH lines are built from the same ordered rows in the
-- same aggregate, so their point counts are equal by construction
track_runs AS (
    SELECT
        rv.track_id AS track_id,
        rv.run_id AS run_id,
        ST_MakeLine(ST_MakePoint(rv.tx, rv.ty) ORDER BY rv.i)
            AS track_line,
        ST_MakeLine(
            ST_MakePoint(
                round(rv.alt * 100),
                (rv.ts_s - tb.base_ts)::float8
            )
            ORDER BY rv.i
        ) AS profile_line
    FROM run_vertices rv
        INNER JOIN track_base tb
            ON tb.track_id = rv.track_id
    WHERE rv.seg_in OR rv.prev_seg_in
    GROUP BY rv.track_id, rv.run_id
    HAVING count(*) >= 2
),

-- layer 1: track lines -- MULTILINESTRING, [x, y] per point
-- (track attributes are joined once, over the grouped result)
track_geometry AS (
    SELECT
        ST_Collect(tr.track_line ORDER BY tr.run_id) AS mvt_track_geom,
        tr.track_id AS track_id,
        p.activity_type AS activity_type,
        p.user_short_id AS user_short_id,
        p.begin_timestamp AS begin_timestamp,
        p.track_name AS track_name
    FROM track_runs tr
        INNER JOIN track.properties p
            ON p.track_id = tr.track_id
    GROUP BY
        tr.track_id,
        p.activity_type,
        p.user_short_id,
        p.begin_timestamp,
        p.track_name
),

-- layer 2: profiles -- MULTILINESTRING, [alt_cm, dt_s] per point, the same
-- parts and the same points as layer 1
profile_geometry AS (
    SELECT
        ST_Collect(tr.profile_line ORDER BY tr.run_id) AS mvt_profile_geom,
        tr.track_id AS track_id,
        p.activity_type AS activity_type,
        p.user_short_id AS user_short_id,
        tb.base_ts AS base_timestamp
    FROM track_runs tr
        INNER JOIN track_base tb
            ON tb.track_id = tr.track_id
        INNER JOIN track.properties p
            ON p.track_id = tr.track_id
    GROUP BY
        tr.track_id,
        p.activity_type,
        p.user_short_id,
        tb.base_ts
),

-- layer 3: transformed and clipped start points (2d only, GEOS is safe)
point_geometry AS (
    SELECT
        ST_AsMVTGeom(
            ST_Force2D(ST_StartPoint(it.line)),
            (SELECT env FROM tile_envelope),
            extent => 4096, buffer => 128, clip_geom => true
        ) AS mvt_point_geom,
        p.track_id AS track_id,
        p.activity_type AS activity_type,
        p.user_short_id AS user_short_id
    FROM intersecting_track it
        INNER JOIN track.properties p
            ON it.id = p.track_id
)

-- binary tile
SELECT
    1 AS layer_ordering,
    COALESCE(
        ST_AsMVT(
            track_geometry.*,
            'otrails-track',
            4096,
            'mvt_track_geom',
            'track_id'
        ),
        ''
    ) AS layer
FROM track_geometry

UNION ALL

SELECT
    2 AS layer_ordering,
    COALESCE(
        ST_AsMVT(
            profile_geometry.*,
            'otrails-track-profile',
            4096,
            'mvt_profile_geom',
            'track_id'
        ),
        ''
    ) AS layer
FROM profile_geometry

UNION ALL

SELECT
    3 AS layer_ordering,
    COALESCE(
        ST_AsMVT(
            point_geometry.*,
            'otrails-track-start',
            4096,
            'mvt_point_geom',
            'track_id'
        ),
        ''
    ) AS layer
FROM point_geometry

ORDER BY layer_ordering ASC;
