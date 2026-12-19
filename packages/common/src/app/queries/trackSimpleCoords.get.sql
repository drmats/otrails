--
-- @license BSD-2-Clause
-- @copyright Mat. 2026-present
--




-- all vertices of a single track as parallel float8 arrays
-- (lon, lat, height above the ellipsoid, epoch ms)
SELECT
    array_agg(ST_X(dp.geom) ORDER BY dp.path[1]) AS lon,
    array_agg(ST_Y(dp.geom) ORDER BY dp.path[1]) AS lat,
    array_agg(ST_Z(dp.geom) ORDER BY dp.path[1]) AS alt,
    array_agg(ST_M(dp.geom) ORDER BY dp.path[1]) AS t
FROM track.simple s CROSS JOIN LATERAL ST_DumpPoints(s.line) AS dp
WHERE s.id = $<id>;
