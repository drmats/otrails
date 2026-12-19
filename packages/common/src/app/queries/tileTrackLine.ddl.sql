--
-- @license BSD-2-Clause
-- @copyright Mat. 2026-present
--




-- ...
CREATE SCHEMA IF NOT EXISTS tile;




-- tile-oriented derivative of track.simple.line.
--
-- disposable: it can be dropped and rebuilt from the source of truth at
-- any time (bump pipeline_version whenever the derivation changes).
--
-- line: LINESTRING ZM, EPSG:3857
--   x, y -- web mercator (m)
--   z    -- height (m) above the EGM2008 GEOID (as the EPSG:3855 vertical
--           CRS and Terrarium terrain tiles); the vertical datum is carried
--           by this comment, not by the SRID (web mercator is 2d)
--   m    -- timestamp, epoch milliseconds (unchanged)
--
-- computed by the backend (x, y: spherical mercator, R = 6378137;
-- z: h_ellipsoid - N(lon, lat)), written together with track.simple.
CREATE TABLE IF NOT EXISTS tile.track_line (
    track_id                INTEGER PRIMARY KEY
                            REFERENCES track.simple (id)
                            ON DELETE CASCADE,
    pipeline_version        SMALLINT NOT NULL,
    line                    GEOMETRY(LINESTRINGZM, 3857) NOT NULL
);

COMMENT ON COLUMN tile.track_line.line IS $comment$
x, y = Web Mercator [m];
z = altitude [m] over geoid EGM2008;
m = epoch [ms];
$comment$;
