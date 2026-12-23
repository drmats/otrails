/**
 * Otrails - trails, open.
 *
 * @license BSD-2-Clause
 * @copyright Mat. 2024-present
 */

import { basename, join } from "node:path";
import { isString, undefinedToNull } from "@xcmats/js-toolbox/type";

import type { CliAction } from "~common/framework/actions";
import { exportDataStructure } from "~common/app/models/garmin";
import { useMemory } from "~cli/setup/memory";
import { info, infonl, progress, shoutnl } from "~common/lib/terminal";
import { printError } from "~common/lib/error";
import { poolMap } from "~common/lib/async";
import { Counts } from "~common/lib/dev";
import { insertOnce } from "~common/lib/pgsql";
import {
    collectFailures,
    finishRun,
    printFailures,
} from "~common/lib/report";
import { toLinestringZm } from "~common/geo/tools";
import {
    containData,
    extractBeginTimestamp,
    extractTrack,
    getFitFilenames,
    parseFitFile,
} from "~common/fit/lib";

import trackSimpleCheckQuery from "~common/app/queries/trackSimple.check.sql";
import trackSimpleDdlQuery from "~common/app/queries/trackSimple.ddl.sql";
import trackSimpleInsertQuery from "~common/app/queries/trackSimple.insert.sql";




/**
 * Number of fit files processed at the same time.
 */
const POOL_SIZE = 8;




/**
 * Process fit-file activities.
 */
export const processFits: CliAction<{
    userShortId?: string;
}> = async ({ userShortId }) => {

    const { db, sql, vars } = useMemory();

    // extract process configuration variables
    const { extractsDir } = vars;

    try {

        // check variables validity
        if (!isString(extractsDir)) {
            throw new Error("Missing or malformed [extractsDir] variable.");
        }

        // check arguments validity
        if (!isString(userShortId)) {
            throw new Error("Provide [userShortId].");
        }

        // extract directory
        const extractDir = join(extractsDir, userShortId);

        // fit-file directory (inside extract directory)
        const tracksDir = join(extractDir, exportDataStructure.tracksDir);

        // fit-file activity filenames
        const fitFilenames =
            (await getFitFilenames(tracksDir))
                .map((f) => join(tracksDir, f));

        // ensure the presence of simple track data table
        await db.none(sql(trackSimpleDdlQuery));

        // summary
        const stats = {
            inserted: 0,
            skipped: {} as Counts,
        };

        // ingest a single fit file (tasks run concurrently)
        const ingestFit = async (fitFilename: string): Promise<void> => {

            // filename without directory
            const sourceName = basename(fitFilename);

            // check if processed file already exists in db
            // (parsing big files is time-consuming, so we can avoid it)
            const { track_found: trackFound } =
                await db.one<{ track_found: boolean }>(
                    sql(trackSimpleCheckQuery),
                    { source_name: sourceName },
                );

            // skip already processed fit-files
            if (trackFound) {
                Counts.bump(stats.skipped, "already ingested");
                return;
            }

            // fit-file contents (parsed)
            const fit = await parseFitFile(fitFilename);
            const activity = fit.activity;

            // skip "empty" (no track data) fit-files
            if (!containData(activity)) {
                Counts.bump(stats.skipped, "no track data");
                return;
            }

            // find "start event" timestamp
            const beginTimestamp = extractBeginTimestamp(activity);

            // skip fit-files without "start" event
            if (!beginTimestamp) {
                Counts.bump(stats.skipped, "no start event");
                return;
            }

            // extract track from activity
            const track = extractTrack(activity);

            // skip empty tracks
            if (track.length === 0) {
                Counts.bump(stats.skipped, "empty track");
                return;
            }

            // insert track as a linestring (the same activity may well be
            // there already: that is not an error)
            const outcome = await insertOnce(() => db.one(
                sql(trackSimpleInsertQuery),
                {
                    user_short_id: userShortId,
                    source_type: "fit",
                    source_name: sourceName,
                    activity_timestamp: undefinedToNull(activity.timestamp),
                    sport: undefinedToNull(
                        activity.sports[0]?.sport?.toLowerCase(),
                    ),
                    begin_timestamp: beginTimestamp,
                    wkt: toLinestringZm(track),
                },
            ));
            if (outcome === "duplicate") {
                Counts.bump(stats.skipped, "duplicate activity");
                return;
            }

            stats.inserted += 1;

        };

        // process fit files (several at a time)
        info("number of fit files: "); shoutnl(fitFilenames.length);
        const results = await poolMap(fitFilenames, ingestFit, {
            concurrency: POOL_SIZE,
            onProgress: (done, total) => progress(done, total),
        });
        infonl();

        // summary
        const failures = collectFailures(
            fitFilenames, results, (fitFilename) => basename(fitFilename),
        );
        info("inserted: "); shoutnl(stats.inserted);
        Counts.print("skipped", stats.skipped);
        printFailures(failures);
        finishRun(failures.length);

    } catch (e) {
        printError(e);
        process.exit(1);
    }

    return;

};
