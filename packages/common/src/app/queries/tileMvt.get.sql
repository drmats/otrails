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
-- where the data comes from
-- -------------------------
-- nothing is simplified here: that was done once per track and zoom level
-- (tile.lod_line, see tileLodFunctions.ddl.sql), the results were cut into
-- spatially indexed chunks (tile.track_lod_chunk, tileTrackLod.ddl.sql).
-- the query takes the chunks whose bounding boxes touch the tile (plus its
-- buffer) from the GiST index of the zoom level, and turns them into
-- tile geometry:
--
--   chunks near the tile  ->  vertices in tile pixels  ->  segments
--   crossing the tile  ->  runs of consecutive segments  ->  parts
--
-- (tiles of a track are cut from the same vertices, so neighbouring tiles
-- always agree about where the track goes.)
--
-- which tracks are rendered: the ones with properties (track.properties).
--
-- CONTRACT (frontend)
-- -------------------
-- both line layers hold one feature per track (feature id = track_id,
-- features ordered by track_id) and the geometry of a feature is a
-- MULTI-line: a list of "parts". a track that leaves the tile + buffer and
-- comes back is split into several parts, so no chord is ever drawn across
-- the tile.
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
--   alt_m = x / 100                     -- height above the EGM2008 geoid
--   ts_s  = base_timestamp + y          -- epoch seconds
--
-- `base_timestamp` (epoch seconds of the first point of the first part) is
-- a feature attribute of the profile layer.
--
-- INVARIANTS (guaranteed by the LOD lines)
-- ----------------------------------------
--   * timestamps (whole seconds) are STRICTLY increasing along a track, so
--     y is strictly increasing and the profile line never has repeated
--     consecutive points.
--   * the track line never has repeated consecutive points either.
--   * every part has at least 2 points.
--
-- CLIPPING
-- --------
-- by SEGMENTS: a segment is kept when its bounding box overlaps the tile
-- with buffer (-128..4224 px on both axes). consecutive kept segments form
-- a "run" = a part. no new points are interpolated at the border: a segment
-- crossing the box is kept whole (renderers clip it).
-- chunks of a LOD line share one vertex with their neighbours; vertices
-- are numbered along the whole line, so a gap in the numbers (a chunk that
-- was not near the tile) ends a run.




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

-- the tile in the global pixel grid of the zoom level:
--   ox, oy -- pixel of the top-left corner of the tile
--   box    -- the tile with its buffer (128 px)
frame AS (
    SELECT
        4096 * (SELECT v FROM x) AS ox,
        4096 * (SELECT v FROM y) AS oy
),

box AS (
    SELECT ST_MakeEnvelope(
        f.ox - 128, f.oy - 128,
        f.ox + 4096 + 128, f.oy + 4096 + 128,
        0
    ) AS geom
    FROM frame f
),

-- chunks of LOD lines touching the tile with its buffer (GiST index of
-- the partition of this zoom level)
near_chunks AS (
    SELECT c.track_id, c.i0, c.line_px
    FROM tile.track_lod_chunk c
        CROSS JOIN box b
    WHERE
        c.z = $<z>::smallint AND
        c.line_px && b.geom AND
        EXISTS (
            SELECT 1 FROM track.properties p WHERE p.track_id = c.track_id
        )
),

-- every vertex of the chunks in tile pixels, numbered along the whole
-- LOD line of its track
--   alt  -- height above the geoid (m)
--   ts_s -- epoch seconds
chunk_vertices AS (
    SELECT
        nc.track_id AS track_id,
        nc.i0 + dp.path[1] - 1 AS i,
        ST_X(dp.geom) - f.ox AS tx,
        ST_Y(dp.geom) - f.oy AS ty,
        ST_Z(dp.geom) AS alt,
        ST_M(dp.geom)::bigint AS ts_s
    FROM near_chunks nc
        CROSS JOIN frame f
        CROSS JOIN LATERAL ST_DumpPoints(nc.line_px) AS dp
),

-- neighbouring chunks share a vertex: keep it once
vertices AS (
    SELECT DISTINCT ON (cv.track_id, cv.i)
        cv.track_id, cv.i, cv.tx, cv.ty, cv.alt, cv.ts_s
    FROM chunk_vertices cv
    ORDER BY cv.track_id, cv.i
),

-- segment i -> i+1 "crosses" the tile when its bbox overlaps the tile + buffer
-- box (-128..4224 on both axes); a superset of the real intersection,
-- the renderer clips the rest. there is no segment over a gap in numbers
segment_flags AS (
    SELECT
        q.track_id, q.i, q.tx, q.ty, q.alt, q.ts_s,
        (
            q.ni IS NOT NULL AND
            q.ni = q.i + 1 AND
            least(q.tx, q.ntx) <= 4224 AND
            greatest(q.tx, q.ntx) >= -128 AND
            least(q.ty, q.nty) <= 4224 AND
            greatest(q.ty, q.nty) >= -128
        ) AS seg_in
    FROM (
        SELECT
            v.*,
            lead(v.i) OVER w AS ni,
            lead(v.tx) OVER w AS ntx,
            lead(v.ty) OVER w AS nty
        FROM vertices v
        WINDOW w AS (PARTITION BY v.track_id ORDER BY v.i)
    ) q
),

run_flags AS (
    SELECT
        sf.*,
        coalesce(lag(sf.seg_in) OVER w, false) AS prev_seg_in
    FROM segment_flags sf
    WINDOW w AS (PARTITION BY sf.track_id ORDER BY sf.i)
),

-- a run starts at a vertex whose outgoing segment crosses the tile while
-- the incoming one does not; run_id is the running count of such starts.
-- vertices that belong to no run (neither segment crosses) are filtered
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

-- layer 3: start points of the tracks starting in the tile with its
-- buffer (GiST index on the start points)
point_geometry AS (
    SELECT
        ST_AsMVTGeom(
            tl.start_point,
            (SELECT env FROM tile_envelope),
            extent => 4096, buffer => 128, clip_geom => true
        ) AS mvt_point_geom,
        p.track_id AS track_id,
        p.activity_type AS activity_type,
        p.user_short_id AS user_short_id
    FROM tile.track_line tl
        INNER JOIN track.properties p
            ON p.track_id = tl.track_id
    WHERE tl.start_point && ST_TileEnvelope(
        (SELECT v FROM z),
        (SELECT v FROM x),
        (SELECT v FROM y),
        margin => (128.0 / 4096)
    )
)

-- binary tile
-- (features ordered by track_id: the same data gives the same bytes)
SELECT
    1 AS layer_ordering,
    COALESCE(
        ST_AsMVT(
            layer_rows.*,
            'otrails-track',
            4096,
            'mvt_track_geom',
            'track_id'
        ),
        ''
    ) AS layer
FROM (SELECT * FROM track_geometry ORDER BY track_id) AS layer_rows

UNION ALL

SELECT
    2 AS layer_ordering,
    COALESCE(
        ST_AsMVT(
            layer_rows.*,
            'otrails-track-profile',
            4096,
            'mvt_profile_geom',
            'track_id'
        ),
        ''
    ) AS layer
FROM (SELECT * FROM profile_geometry ORDER BY track_id) AS layer_rows

UNION ALL

SELECT
    3 AS layer_ordering,
    COALESCE(
        ST_AsMVT(
            layer_rows.*,
            'otrails-track-start',
            4096,
            'mvt_point_geom',
            'track_id'
        ),
        ''
    ) AS layer
FROM (SELECT * FROM point_geometry ORDER BY track_id) AS layer_rows

ORDER BY layer_ordering ASC;
