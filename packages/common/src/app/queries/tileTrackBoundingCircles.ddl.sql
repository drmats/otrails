--
-- @license BSD-2-Clause
-- @copyright Mat. 2024-present
--

-- requires (in this order): tile.track_simplified (see coverage.ddl.sql)




-- ...
CREATE SCHEMA IF NOT EXISTS tile;




-- track minimum bounding circles:
-- circle centers intended to be used as track marks for low zoom levels.
--
-- computed in web mercator from the simplified 2d track lines (the same
-- set of tracks the tiles are rendered from); `radius` is in web mercator
-- units. center and bounding circle are returned in WGS84.
DROP MATERIALIZED VIEW IF EXISTS tile.track_circle CASCADE;
CREATE MATERIALIZED VIEW tile.track_circle AS (
    WITH
    bounding_radius AS (
        SELECT
            s.track_id AS track_id,
            s.line AS track,
            (ST_MinimumBoundingRadius(s.line)).*
        FROM tile.track_simplified s
    )
    SELECT
        track_id,
        ST_Transform(center, 4326) AS center,
        ST_Transform(ST_MinimumBoundingCircle(track), 4326) AS bounding,
        radius
    FROM bounding_radius
)
WITH NO DATA;
REFRESH MATERIALIZED VIEW tile.track_circle;
