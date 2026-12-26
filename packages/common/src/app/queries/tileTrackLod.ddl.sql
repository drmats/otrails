--
-- @license BSD-2-Clause
-- @copyright Mat. 2026-present
--

-- where the levels of detail of tracks are kept.
-- requires (in this order): tile.track_line (tileTrackLine.ddl.sql),
-- functions from tileLodFunctions.ddl.sql are used to fill these tables
-- (see tileTrackLod.rebuild.sql).
--
--   tile.track_line         the track, in full detail
--        |
--        v   tile.lod_line(line, zoom)        (expensive, once per zoom)
--   tile.track_lod          the "ladder": one simplified line per zoom
--        |
--        v   tile.lod_chunks(line_px)         (cheap)
--   tile.track_lod_chunk    the ladder cut into spatially indexed chunks;
--                           this is what tile queries read




-- ...
CREATE SCHEMA IF NOT EXISTS tile;




-- the ladder: one line per track and zoom level (a track too small for a
-- zoom level has no line there).
--
-- line_px: LINESTRING ZM without SRID, in the global pixel grid of the
-- zoom level (4096 px per tile: tile (x, y) covers pixels
-- [4096 * x, 4096 * (x + 1)] by [4096 * y, 4096 * (y + 1)])
--   x, y -- pixels, integers
--   z    -- height (m) above the EGM2008 geoid
--   m    -- timestamp, epoch SECONDS (strictly increasing)
CREATE TABLE IF NOT EXISTS tile.track_lod (
    track_id    INTEGER     NOT NULL
                REFERENCES tile.track_line (track_id) ON DELETE CASCADE,
    z           SMALLINT    NOT NULL,
    line_px     GEOMETRY(LINESTRINGZM, 0) NOT NULL,
    PRIMARY KEY (track_id, z)
);




-- the ladder cut into chunks (see tile.lod_chunks): neighbouring chunks
-- share one vertex, `i0` is the number of the first vertex of a chunk in
-- the whole LOD line.
--
-- the table is partitioned by zoom level, so every zoom level has its own
-- small GiST index on the chunk bounding boxes, and a tile query touches
-- only the index of its own zoom level.
CREATE TABLE IF NOT EXISTS tile.track_lod_chunk (
    track_id    INTEGER     NOT NULL,
    z           SMALLINT    NOT NULL,
    i0          INTEGER     NOT NULL,
    line_px     GEOMETRY(LINESTRINGZM, 0) NOT NULL,
    PRIMARY KEY (track_id, z, i0),
    FOREIGN KEY (track_id, z)
                REFERENCES tile.track_lod (track_id, z)
                ON DELETE CASCADE
) PARTITION BY LIST (z);

CREATE INDEX IF NOT EXISTS track_lod_chunk_line_px_gix
    ON tile.track_lod_chunk USING gist (line_px);




-- one partition per zoom level (0..22: pixel coordinates still fit
-- double precision comfortably)
DO $$
BEGIN
    FOR zoom IN 0..22 LOOP
        EXECUTE format(
            'CREATE TABLE IF NOT EXISTS tile.track_lod_chunk_z%s ' ||
            'PARTITION OF tile.track_lod_chunk FOR VALUES IN (%s)',
            lpad(zoom::text, 2, '0'), zoom
        );
    END LOOP;
END
$$;
