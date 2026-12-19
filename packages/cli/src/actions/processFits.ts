/**
 * Otrails - trails, open.
 *
 * @license BSD-2-Clause
 * @copyright Mat. 2024-present
 */

import { basename, join } from "node:path";
import { map } from "@xcmats/js-toolbox/async";
import { isString, undefinedToNull } from "@xcmats/js-toolbox/type";

import type { CliAction } from "~common/framework/actions";
import { exportDataStructure } from "~common/app/models/garmin";
import { useMemory } from "~cli/setup/memory";
import { info, infonl, oknl, progress, shoutnl } from "~common/lib/terminal";
import { printError } from "~common/lib/error";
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

        // process fit files file-by-file
        info("number of fit files: "); shoutnl(fitFilenames.length);
        await map(fitFilenames) (async (fitFilename, i) => {

            // progress-bar
            progress(i + 1, fitFilenames.length);

            try {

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
                if (trackFound) return;

                // fit-file contents (parsed)
                const fit = await parseFitFile(fitFilename);
                const activity = fit.activity;

                // skip "empty" (no track data) fit-files
                if (!containData(activity)) return;

                // find "start event" timestamp
                const beginTimestamp = extractBeginTimestamp(activity);

                // skip fit-files without "start" event
                if (!beginTimestamp) return;

                // extract track from activity
                const track = extractTrack(activity);

                // skip empty tracks
                if (track.length === 0) return;

                // insert track as a linestring
                await db.one(sql(trackSimpleInsertQuery), {
                    user_short_id: userShortId,
                    source_type: "fit",
                    source_name: sourceName,
                    activity_timestamp: undefinedToNull(activity.timestamp),
                    sport: undefinedToNull(activity.sports[0]?.sport?.toLowerCase()),
                    begin_timestamp: beginTimestamp,
                    wkt: toLinestringZm(track),
                });

            } catch {
                return;
            }

        });

        infonl(); oknl("DONE");

    } catch (e) {
        printError(e);
        process.exit(1);
    }

    return;

};
