--
-- @license BSD-2-Clause
-- @copyright Mat. 2026-present
--




-- insert or replace the derived tile line of a track
INSERT INTO tile.track_line (track_id, pipeline_version, line)
VALUES (
    $<id>,
    $<version>,
    ST_GeomFromText($<wkt>, 3857)
)
ON CONFLICT (track_id) DO UPDATE SET
    pipeline_version = EXCLUDED.pipeline_version,
    line = EXCLUDED.line;
