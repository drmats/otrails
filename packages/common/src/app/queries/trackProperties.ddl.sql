--
-- @license BSD-2-Clause
-- @copyright Mat. 2024-present
--




-- ...
CREATE SCHEMA IF NOT EXISTS track;




-- track properties (no geometry -- geometry lives in tile.track_line)
-- for garmin "sport" and igc flight sources.
-- defines the set of tracks that get rendered into tiles.
DROP MATERIALIZED VIEW IF EXISTS track.properties CASCADE;
CREATE MATERIALIZED VIEW track.properties AS (
    SELECT
        garmin.sport.track_id AS track_id,
        garmin.sport.activity_type AS activity_type,
        garmin.sport.user_short_id AS user_short_id,
        garmin.sport.begin_timestamp::text AS begin_timestamp,
        garmin.sport.track_name AS track_name
    FROM garmin.sport
    UNION ALL
    SELECT
        track.simple.id AS track_id,
        track.simple.sport AS activity_type,
        track.simple.user_short_id AS user_short_id,
        track.simple.begin_timestamp::text AS begin_timestamp,
        track.simple.source_name AS track_name
    FROM track.simple
    WHERE
        track.simple.sport = 'paragliding' OR
        track.simple.sport = 'tandem_paragliding'
)
WITH NO DATA;
CREATE UNIQUE INDEX IF NOT EXISTS properties_track_id_idx
    ON track.properties USING btree (track_id);
REFRESH MATERIALIZED VIEW track.properties;
