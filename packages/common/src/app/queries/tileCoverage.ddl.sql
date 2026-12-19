--
-- @license BSD-2-Clause
-- @copyright Mat. 2024-present
--

-- tile coverage, computed from tile.track_line -- everything here is in
-- web mercator (EPSG:3857), the same space the tiles are rendered in, so
-- no coordinate transformation takes place anywhere in this file.
--
-- requires (in this order): tile.track_line (filled), track.properties




-- ...
CREATE SCHEMA IF NOT EXISTS tile;




-- simplified 2d track geometries (for hulls and intersections).
-- only tracks that will actually be rendered (the ones with properties).
--
-- tolerance 10.0 is in web mercator units (m) and must stay well below the
-- tile buffer at the finest zoom: 128 / 4096 * 2446 ~ 76 m at z14
-- (the simplified line may drift away from the real one by up to the
-- tolerance; the margin absorbs it).
DROP MATERIALIZED VIEW IF EXISTS tile.track_simplified CASCADE;
CREATE MATERIALIZED VIEW tile.track_simplified AS (
    SELECT
        tl.track_id AS track_id,
        ST_Simplify(ST_Force2D(tl.line), 10.0, true) AS line
    FROM tile.track_line tl
        INNER JOIN track.properties p
            ON p.track_id = tl.track_id
)
WITH NO DATA;
CREATE UNIQUE INDEX IF NOT EXISTS tile_track_simplified_track_id_idx
    ON tile.track_simplified USING btree (track_id);
CREATE INDEX IF NOT EXISTS tile_track_simplified_line_gix
    ON tile.track_simplified USING gist (line);
REFRESH MATERIALIZED VIEW tile.track_simplified;




-- tracked activities coverage (union of envelopes)
DROP MATERIALIZED VIEW IF EXISTS tile.track_bounds_union CASCADE;
CREATE MATERIALIZED VIEW tile.track_bounds_union AS (
    SELECT ST_Union(ST_Envelope(line)) AS boundary
    FROM tile.track_simplified
)
WITH NO DATA;
REFRESH MATERIALIZED VIEW tile.track_bounds_union;




-- tracked activities detailed coverage (union of convex hulls)
DROP MATERIALIZED VIEW IF EXISTS tile.track_hulls_union CASCADE;
CREATE MATERIALIZED VIEW tile.track_hulls_union AS (
    SELECT ST_Union(ST_ConvexHull(line)) AS hull
    FROM tile.track_simplified
)
WITH NO DATA;
REFRESH MATERIALIZED VIEW tile.track_hulls_union;




-- tracked activities mvt tiles coverage (max zoom 14),
-- first approximation - intersecting with precomputed activity geometries
-- convex hulls (no "holes" inside closed or c-shaped activity track-lines)
DROP MATERIALIZED VIEW IF EXISTS tile.track_approx_mvt_envelope CASCADE;
CREATE MATERIALIZED VIEW tile.track_approx_mvt_envelope AS (
    WITH RECURSIVE

    -- boundary (single row with merged geometry), already in web mercator
    bounds (boundary) AS (
        SELECT hull AS boundary
        FROM tile.track_hulls_union
    ),

    -- coordinates of direct subtiles (one-zoom-level deeper)
    delta (x, y) AS (
        VALUES
            (0, 0),
            (0, 1),
            (1, 0),
            (1, 1)
    ),

    -- all coordinates of mvt tiles intersecting with boundary geometry
    -- top-down recursive CTE (zoom level 0 to zoom level 14)
    tile_coords (z, x, y) AS (
        SELECT 0, 0, 0
        UNION ALL
        SELECT
            z + 1,
            2 * tile_coords.x + delta.x,
            2 * tile_coords.y + delta.y
        FROM tile_coords CROSS JOIN delta
        WHERE
            z < 14 AND
            ST_Intersects(
                ST_TileEnvelope(
                    z + 1,
                    2 * tile_coords.x + delta.x,
                    2 * tile_coords.y + delta.y,
                    margin => (128.0 / 4096)
                ),
                (SELECT boundary FROM bounds)
            )
    )

    -- all mvt tile coordinates with web mercator tile envelopes
    -- (including the tile buffer) and a spatial index for further querying
    SELECT
        z, x, y,
        ST_TileEnvelope(z, x, y, margin => (128.0 / 4096)) AS envelope
    FROM tile_coords
)
WITH NO DATA;
CREATE INDEX IF NOT EXISTS track_approx_mvt_envelope_envelope_gix
    ON tile.track_approx_mvt_envelope USING gist (envelope);
REFRESH MATERIALIZED VIEW tile.track_approx_mvt_envelope;




-- all mvt tile coordinates to track intersection mapping
-- (z, x, y) -> track_id[]
DROP MATERIALIZED VIEW IF EXISTS tile.track_mvt_intersection CASCADE;
CREATE MATERIALIZED VIEW tile.track_mvt_intersection AS (
    WITH RECURSIVE

    -- all finest-zoom-level tile coordinates with corresponding track ids
    z14_tiles (z, x, y, track_id) AS (
        SELECT
            approx_envelope.z AS z,
            approx_envelope.x AS x,
            approx_envelope.y AS y,
            simplified.track_id AS track_id
        FROM tile.track_approx_mvt_envelope approx_envelope
            INNER JOIN tile.track_simplified simplified
                ON ST_Intersects(simplified.line, approx_envelope.envelope)
        WHERE approx_envelope.z = 14
    ),

    -- all tile coordinates with corresponding track ids
    -- bottom-up recursive CTE (zoom level 14 to zoom level 0)
    tile_coords (z, x, y, track_id) AS (
        SELECT * FROM z14_tiles
        UNION
        SELECT z - 1, x / 2, y / 2, track_id
        FROM tile_coords
        WHERE z > 0
    )

    -- sorted mapping
    SELECT *
    FROM tile_coords
    ORDER BY z, x, y ASC
)
WITH NO DATA;
CREATE UNIQUE INDEX IF NOT EXISTS track_mvt_intersection_zxy_track_idx
    ON tile.track_mvt_intersection USING btree (z, x, y, track_id);
REFRESH MATERIALIZED VIEW tile.track_mvt_intersection;




-- set of mvt envelopes with exact covering of track geometry
-- (inspection view, envelopes in WGS84)
DROP VIEW IF EXISTS tile.track_mvt_envelope CASCADE;
CREATE VIEW tile.track_mvt_envelope AS (
    SELECT *
    FROM (
        SELECT
            z, x, y,
            count(track_id) AS intersections,
            ST_Transform(ST_TileEnvelope(z, x, y), 4326) AS envelope
        FROM tile.track_mvt_intersection
        GROUP BY z, x, y
    ) AS t
    ORDER BY intersections DESC, z, x, y ASC
);
