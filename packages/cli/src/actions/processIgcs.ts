/**
 * Otrails - trails, open.
 *
 * @license BSD-2-Clause
 * @copyright Mat. 2024-present
 */

import { basename, join } from "node:path";
import { isString } from "@xcmats/js-toolbox/type";

import type { CliAction } from "~common/framework/actions";
import { useMemory } from "~cli/setup/memory";
import { info, infonl, oknl, progress, shoutnl } from "~common/lib/terminal";
import { printError } from "~common/lib/error";
import { poolMap } from "~common/lib/async";
import { insertOnce } from "~common/lib/pgsql";
import { Counts } from "~common/lib/dev";
import {
    collectFailures,
    finishRun,
    printFailures,
} from "~common/lib/report";
import { positiveNumber } from "~common/lib/math";
import { isNonEmptyString } from "~common/lib/string";
import { toLinestringZm } from "~common/geo/tools";
import { loadGeoidGrid } from "~common/geo/geoid";
import { normalizeIgcAltitude } from "~common/igc/altitude";
import {
    type TerrainSource,
    TerrainUnavailableError,
    createTerrainSampler,
    createTerrainSource,
} from "~common/geo/terrain";
import {
    extractBeginTimestamp,
    extractTrack,
    getIgcFilenames,
    parseIgcFile,
} from "~common/igc/lib";

import trackSimpleCheckQuery from "~common/app/queries/trackSimple.check.sql";
import trackSimpleDdlQuery from "~common/app/queries/trackSimple.ddl.sql";
import trackSimpleInsertQuery from "~common/app/queries/trackSimple.insert.sql";




/**
 * Number of igc files processed at the same time.
 */
const POOL_SIZE = 8;




/**
 * Finest zoom levels of the mapterhorn terrain source.
 */
const MAPTERHORN_MAX_ZOOM = 17;




/**
 * Finest zoom levels of the open elevation data terrain source.
 */
const OPEN_ELEVATION_MAX_ZOOM = 15;




/**
 * Default ceiling of the constant altitude shift (m).
 */
const DEFAULT_MAX_ALTITUDE_SHIFT = 100;




/**
 * Process IGC flights.
 */
export const processIgcs: CliAction<{
    folder?: string;
    userShortId?: string;
    tandem?: boolean;
}> = async ({ folder, userShortId, tandem }) => {

    const { db, sql, vars } = useMemory();

    // extract process configuration variables
    const {
        flightsDir,
        geoidGridPath,
        mapterhornUrl,
        openElevationUrl,
        maxAltitudeShift,
    } = vars;

    try {

        // check variables validity
        if (!isString(flightsDir)) {
            throw new Error("Missing or malformed [flightsDir] variable.");
        }
        if (!isString(geoidGridPath)) {
            throw new Error("Missing or malformed [geoidGridPath] variable.");
        }

        // check arguments validity
        if (!isString(folder) || !isString(userShortId)) {
            throw new Error("Provide [folder] and [userShortId].");
        }

        // terrain sources (priority order); both are optional ZXY templates
        const terrainSources: TerrainSource[] = [];
        if (isNonEmptyString(mapterhornUrl)) {
            terrainSources.push(createTerrainSource({
                name: "mapterhorn",
                urlTemplate: mapterhornUrl,
                maxZoom: MAPTERHORN_MAX_ZOOM,
            }));
        }
        if (isNonEmptyString(openElevationUrl)) {
            terrainSources.push(createTerrainSource({
                name: "openElevation",
                urlTemplate: openElevationUrl,
                maxZoom: OPEN_ELEVATION_MAX_ZOOM,
            }));
        }
        if (terrainSources.length === 0) {
            info(
                "no terrain source configured: altitudes will be converted, " +
                "but not verified nor shifted",
            ); infonl();
        }

        // altitude shift ceiling
        const maxShift = positiveNumber(
            maxAltitudeShift, DEFAULT_MAX_ALTITUDE_SHIFT,
        );

        // geoid grid
        info("loading geoid grid... ");
        const grid = await loadGeoidGrid(geoidGridPath);
        oknl("OK");

        // igc directory
        const tracksDir = join(flightsDir, folder);

        // igc-file activity filenames
        const igcFilenames =
            (await getIgcFilenames(tracksDir))
                .map((f) => join(tracksDir, f));

        // ensure the presence of simple track data table
        await db.none(sql(trackSimpleDdlQuery));

        // summary
        const stats = {
            inserted: 0,
            skipped: {} as Counts,
            datum: {} as Counts,
            shift: {} as Counts,
            advanced: {} as Counts,
        };

        // ingest a single IGC file (tasks run concurrently)
        const ingestIgc = async (igcFilename: string): Promise<void> => {

            // filename without directory
            const sourceName = basename(igcFilename);

            // check if processed file already exists in db
            // (parsing big files is time-consuming, so we can avoid it)
            const { track_found: trackFound } =
                await db.one<{ track_found: boolean }>(
                    sql(trackSimpleCheckQuery),
                    { source_name: sourceName },
                );

            // skip already processed igc-files
            if (trackFound) {
                Counts.bump(stats.skipped, "already ingested");
                return;
            }

            // igc-file contents (parsed)
            const igc = await parseIgcFile(igcFilename);

            // find "start event" timestamp
            const beginTimestamp = extractBeginTimestamp(igc);

            // skip igc-files without "start" event
            if (!beginTimestamp) {
                Counts.bump(stats.skipped, "no start event");
                return;
            }

            // extract track from activity
            // ([lon, lat, altitude, epoch ms] points)
            const rawTrack = extractTrack(igc);

            // skip empty tracks
            if (rawTrack.length === 0) {
                Counts.bump(stats.skipped, "empty track");
                return;
            }

            // altitude: datum assessment, conversion to the ellipsoid
            // and constant vertical shift (terrain sampler memoizes
            // tiles for the duration of this single file)
            const { track, report } = await normalizeIgcAltitude(
                rawTrack,
                {
                    grid,
                    terrain: createTerrainSampler(terrainSources),
                },
                { maxShift },
            );

            // skip tracks without enough valid points
            if (track.length < 2) {
                Counts.bump(stats.skipped, "too few valid points");
                return;
            }

            // insert track as a linestring
            // (the same flight may be there already: that is not an error)
            const outcome = await insertOnce(() => db.one(
                sql(trackSimpleInsertQuery),
                {
                    user_short_id: userShortId,
                    source_type: "igc",
                    source_name: sourceName,
                    activity_timestamp: null,
                    sport: !tandem ? "paragliding" : "tandem_paragliding",
                    begin_timestamp: beginTimestamp,
                    wkt: toLinestringZm(track),
                },
            ));
            if (outcome === "duplicate") {
                Counts.bump(stats.skipped, "duplicate flight");
                return;
            }

            // inserted, tally altitude processing
            stats.inserted += 1;
            Counts.bump(
                stats.datum,
                report.datumVerdict === "unassessed" ||
                    report.datumVerdict === "indeterminate"
                    ? `${report.datumVerdict}, assumed ${report.datumUsed}`
                    : `${report.datumVerdict}, ${report.datumConfidence}`,
            );
            Counts.bump(
                stats.shift,
                report.shiftStatus === "applied" && report.terrainSource
                    ? `applied, ${report.terrainSource}`
                    : report.shiftStatus,
            );
            if (report.terrain === "covered") {
                Counts.bump(stats.advanced, report.advanced);
            }

        };

        // process igc files (several at a time)
        info("number of igc files: "); shoutnl(igcFilenames.length);
        const results = await poolMap(igcFilenames, ingestIgc, {
            concurrency: POOL_SIZE,
            onProgress: (done, total) => progress(done, total),
        });
        infonl();

        // summary
        const failures = collectFailures(
            igcFilenames, results, (igcFilename) => basename(igcFilename),
        );
        const terrainUnavailable = failures.filter(
            ({ error }) => error instanceof TerrainUnavailableError,
        ).length;

        info("inserted: "); shoutnl(stats.inserted);
        Counts.print("skipped", stats.skipped);
        Counts.print("datum", stats.datum);
        Counts.print("shift", stats.shift);
        Counts.print("advanced rule", stats.advanced);
        printFailures(failures);
        if (terrainUnavailable > 0) {
            info(
                `terrain source unavailable for ${terrainUnavailable} ` +
                "file(s): re-run to retry (already ingested ones are skipped)",
            ); infonl();
        }
        finishRun(failures.length);

    } catch (e) {
        printError(e);
        process.exit(1);
    }

    return;

};
