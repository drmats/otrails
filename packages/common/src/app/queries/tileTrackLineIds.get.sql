--
-- @license BSD-2-Clause
-- @copyright Mat. 2026-present
--




-- tracks without a derived tile line, or derived by an older pipeline
SELECT s.id AS id
FROM track.simple s
    LEFT JOIN tile.track_line tl
        ON tl.track_id = s.id
WHERE
    tl.track_id IS NULL OR
    tl.pipeline_version < $<version>
ORDER BY s.id ASC;
