--
-- @license BSD-2-Clause
-- @copyright Mat. 2026-present
--

-- rebuild the levels of detail of one track (parameters: id, maxZoom).
-- run it in the same transaction as the upsert of the track line, so that
-- a track line and its levels of detail never disagree.
--
-- the statements below run one after another as a single implicit
-- transaction.




-- the old ladder (its chunks go with it: ON DELETE CASCADE)
DELETE FROM tile.track_lod
WHERE track_id = $<id>;




-- the ladder: one simplified line per zoom level
-- (a track too small for a zoom level has no line there)
INSERT INTO tile.track_lod (track_id, z, line_px)
SELECT track_id, z, line_px
FROM (
    SELECT
        tl.track_id AS track_id,
        zoom.z AS z,
        tile.lod_line(tl.line, zoom.z) AS line_px
    FROM tile.track_line AS tl
        CROSS JOIN generate_series(0, $<maxZoom>) AS zoom (z)
    WHERE tl.track_id = $<id>
) AS ladder
WHERE line_px IS NOT NULL;




-- the ladder cut into chunks
INSERT INTO tile.track_lod_chunk (track_id, z, i0, line_px)
SELECT lod.track_id, lod.z, chunk.i0, chunk.line_px
FROM tile.track_lod AS lod
    CROSS JOIN LATERAL tile.lod_chunks(lod.line_px) AS chunk
WHERE lod.track_id = $<id>;
