--
-- @license BSD-2-Clause
-- @copyright Mat. 2026-present
--

-- level of detail (LOD) of a track line, and its split into chunks.
--
-- two pure functions, no tables involved (see tileTrackLod.ddl.sql for
-- where their results are kept):
--
--   tile.lod_line(line, zoom)      -- the expensive one: simplification
--   tile.lod_chunks(line_px, size) -- the cheap one: splitting
--
-- the global pixel grid
-- ---------------------
-- tiles of a zoom level are 4096 px wide, so the whole world is
-- 4096 * 2^zoom px wide, and a tile (x, y) covers pixels
--   [4096 * x, 4096 * (x + 1)] horizontally, [4096 * y, 4096 * (y + 1)]
--   vertically
-- of that grid. snapping to integer pixels of the grid is therefore the
-- same thing as snapping to integer tile coordinates in every tile, which
-- is what makes a LOD line computed once usable in all tiles it crosses
-- (and what keeps neighbouring tiles consistent: they see the same
-- vertices).




CREATE SCHEMA IF NOT EXISTS tile;




-- simplified version of a track line for a zoom level, in the global pixel
-- grid of that zoom level.
--
-- input:  EPSG:3857 line, ZM
--           z -- height (m)
--           m -- timestamp, epoch milliseconds
-- output: line without SRID (pixels), ZM, all x and y integers
--           z -- height (m), unchanged
--           m -- timestamp, epoch SECONDS (strictly increasing)
--         or NULL when less than two distinct vertices are left
--
-- steps
--   1. projection to the pixel grid, snapping to integer pixels
--   2. vertices that do not advance the time (by a whole second) are
--      dropped, so that time is strictly increasing along the line
--   3. vertices repeating the previous pixel are dropped
--   4. three Douglas-Peucker simplifications of "helper" lines, each
--      remembers the index of a vertex in Z; a vertex survives if ANY of
--      them keeps it:
--        xy   -- (x, y)                        shape of the track
--        alt  -- (arc length, height)          shape of the height profile
--        time -- (arc length, time)            speed changes and stops
--      plain 2d simplification would flatten steep straight legs and lose
--      their height and time resolution
--   5. repeated pixels are dropped again (A -> B -> A loses B above)
--
-- tolerances are in pixels; for the height profile the tolerance grows
-- when zooming out (`p_alt_exaggeration` * `p_tol_xy` pixels) but never
-- gets finer than `p_alt_min_m` metres (GPS noise); time is normalised by
-- the average speed of the track, so `p_tol_time` reads "as precise as
-- the shape".
CREATE OR REPLACE FUNCTION tile.lod_line(
    p_line              geometry,
    p_zoom              integer,
    p_tol_xy            double precision DEFAULT 6.0,
    p_tol_time          double precision DEFAULT 12.0,
    p_alt_min_m         double precision DEFAULT 2.0,
    p_alt_exaggeration  double precision DEFAULT 2.0
) RETURNS geometry
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
WITH

-- the pixel grid of the zoom level:
--   ps  -- web mercator metres in a pixel
--   mpu -- ground metres in a pixel at the latitude of the track
--          (web mercator stretches distances by cosh(y / R))
--   tol_alt -- tolerance of the height profile, in pixels
cfg AS (
    SELECT
        grid.half_world,
        grid.ps,
        ground.mpu,
        greatest(p_alt_min_m / ground.mpu, p_alt_exaggeration * p_tol_xy)
            AS tol_alt
    FROM (
            SELECT
                pi() * 6378137.0 AS half_world,
                2 * pi() * 6378137.0 / (4096.0 * power(2.0, p_zoom)) AS ps
        ) AS grid,
        LATERAL (
            SELECT grid.ps / cosh(
                ((ST_YMin(p_line) + ST_YMax(p_line)) / 2) / 6378137.0
            ) AS mpu
        ) AS ground
),

-- 1. projection to the pixel grid (2d ST_Affine keeps z and m),
-- snapping to integer pixels
snapped AS (
    SELECT
        ST_RemoveRepeatedPoints(ST_SnapToGrid(
            ST_Affine(
                p_line,
                1 / c.ps, 0.0,
                0.0, -1 / c.ps,
                c.half_world / c.ps,
                c.half_world / c.ps
            ),
            1.0
        )) AS line
    FROM cfg c
),

-- every vertex once (ST_SnapToGrid and ST_RemoveRepeatedPoints leave
-- repeated pixels that differ in z or m, so they are removed in step 3)
raw_vertices AS (
    SELECT
        dp.path[1] AS i,
        ST_X(dp.geom) AS x,
        ST_Y(dp.geom) AS y,
        coalesce(ST_Z(dp.geom), 0) AS alt,
        round(coalesce(ST_M(dp.geom), 0) / 1000.0)::bigint AS ts_s
    FROM snapped s
        CROSS JOIN LATERAL ST_DumpPoints(s.line) AS dp
    WHERE s.line IS NOT NULL
),

-- 2. strictly increasing time: a vertex survives iff its second is greater
-- than every second seen before it (kills duplicates, sub-second sampling
-- and backwards jumps)
monotone_vertices AS (
    SELECT q.i, q.x, q.y, q.alt, q.ts_s
    FROM (
        SELECT
            rv.*,
            max(rv.ts_s) OVER (
                ORDER BY rv.i
                ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
            ) AS prev_max_ts
        FROM raw_vertices rv
    ) q
    WHERE q.prev_max_ts IS NULL OR q.ts_s > q.prev_max_ts
),

-- 3. no repeated consecutive pixels
distinct_vertices AS (
    SELECT q.i, q.x, q.y, q.alt, q.ts_s
    FROM (
        SELECT
            mv.*,
            lag(mv.x) OVER w AS px,
            lag(mv.y) OVER w AS py
        FROM monotone_vertices mv
        WINDOW w AS (ORDER BY mv.i)
    ) q
    WHERE q.px IS NULL OR (q.x, q.y) IS DISTINCT FROM (q.px, q.py)
),

-- arc length along the line (strictly increasing: consecutive pixels differ)
arc_vertices AS (
    SELECT
        s.i, s.x, s.y, s.alt, s.ts_s,
        sum(s.step) OVER (ORDER BY s.i) AS arc
    FROM (
        SELECT
            dv.*,
            coalesce(
                sqrt(
                    (dv.x - lag(dv.x) OVER w) ^ 2 +
                    (dv.y - lag(dv.y) OVER w) ^ 2
                ),
                0
            ) AS step
        FROM distinct_vertices dv
        WINDOW w AS (ORDER BY dv.i)
    ) s
),

-- totals used to turn time into "distance" (strictly increasing time:
-- total_t > 0 whenever there are two vertices)
line_stats AS (
    SELECT
        max(av.arc) AS total_arc,
        min(av.ts_s) AS t0,
        max(av.ts_s) - min(av.ts_s) AS total_t
    FROM arc_vertices av
    HAVING count(*) >= 2
),

-- 4. helper points of the three simplifications; the third coordinate (Z)
-- is the vertex index, which survives ST_Simplify
helper_points AS (
    SELECT av.i, h.kind, h.px, h.py
    FROM arc_vertices av
        CROSS JOIN line_stats ls
        CROSS JOIN cfg c
        CROSS JOIN LATERAL (
            VALUES
                (1, av.x, av.y),
                (2, av.arc, av.alt / c.mpu),
                (3, av.arc,
                    (av.ts_s - ls.t0)::float8 * ls.total_arc / ls.total_t)
        ) AS h (kind, px, py)
),

simplified_helpers AS (
    SELECT
        hp.kind,
        ST_Simplify(
            ST_MakeLine(ST_MakePoint(hp.px, hp.py, hp.i::float8) ORDER BY hp.i),
            CASE hp.kind
                WHEN 1 THEN p_tol_xy
                WHEN 2 THEN (SELECT tol_alt FROM cfg)
                ELSE p_tol_time
            END,
            true
        ) AS helper_line
    FROM helper_points hp
    GROUP BY hp.kind
),

-- vertices kept by any of the three simplifications
kept_index AS (
    SELECT DISTINCT ST_Z(dp.geom)::int AS i
    FROM simplified_helpers sh
        CROSS JOIN LATERAL ST_DumpPoints(sh.helper_line) AS dp
),

-- 5. repeated pixels can reappear after simplification (an out-and-back
-- A -> B -> A loses B). time stays strictly increasing (a subsequence of
-- an increasing sequence)
final_vertices AS (
    SELECT q.i, q.x, q.y, q.alt, q.ts_s
    FROM (
        SELECT
            av.i, av.x, av.y, av.alt, av.ts_s,
            lag(av.x) OVER w AS px,
            lag(av.y) OVER w AS py
        FROM arc_vertices av
            INNER JOIN kept_index ki ON ki.i = av.i
        WINDOW w AS (ORDER BY av.i)
    ) q
    WHERE q.px IS NULL OR (q.x, q.y) IS DISTINCT FROM (q.px, q.py)
)

SELECT ST_MakeLine(
    ST_MakePoint(f.x, f.y, f.alt, f.ts_s::float8) ORDER BY f.i
)
FROM final_vertices f
HAVING count(*) >= 2;
$$;

COMMENT ON FUNCTION tile.lod_line(
    geometry, integer, double precision, double precision,
    double precision, double precision
) IS $comment$
    LOD of an EPSG:3857 ZM track line for a zoom level,
    in the global pixel grid of that zoom level (z = height, m = epoch seconds)
$comment$;




-- splitting a LOD line into chunks of `p_size` vertices (at least 2).
-- neighbouring chunks share exactly one vertex (the last of a chunk is the
-- first of the next one), so every segment of the line belongs to exactly
-- one chunk.
--
-- `i0` is the number (1-based) of the first vertex of the chunk in the
-- whole line: vertex `k` of a chunk (1-based) is the vertex `i0 + k - 1`
-- of the line. a gap in the numbers of vertices of a track means that
-- the chunks in between were not selected.
CREATE OR REPLACE FUNCTION tile.lod_chunks(
    p_line_px   geometry,
    p_size      integer DEFAULT 128
) RETURNS TABLE (i0 integer, line_px geometry)
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
WITH
vertices AS (
    SELECT
        array_agg(dp.geom ORDER BY dp.path[1]) AS points,
        count(*)::integer AS n
    FROM ST_DumpPoints(p_line_px) AS dp
)
SELECT
    c * (p_size - 1) + 1,
    ST_MakeLine(
        v.points[c * (p_size - 1) + 1 : least(c * (p_size - 1) + p_size, v.n)]
    )
FROM vertices v
    CROSS JOIN LATERAL generate_series(
        0, ceil((v.n - 1)::numeric / (p_size - 1))::integer - 1
    ) AS c
$$;

COMMENT ON FUNCTION tile.lod_chunks(geometry, integer) IS $comment$
    Chunks of a line (size vertices each, neighbours share one vertex)
    with the number of their first vertex.
$comment$;
