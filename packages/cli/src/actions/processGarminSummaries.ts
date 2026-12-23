/**
 * Otrails - trails, open.
 *
 * @license BSD-2-Clause
 * @copyright Mat. 2024-present
 */

import { readdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { map } from "@xcmats/js-toolbox/async";
import { isArray, isString } from "@xcmats/js-toolbox/type";

import type { CliAction } from "~common/framework/actions";
import {
    exportDataStructure,
    isSummarizedActivity,
    summarizedActivityToSqlParams,
} from "~common/app/models/garmin";
import { useMemory } from "~cli/setup/memory";
import { info, infonl, progress, shoutnl } from "~common/lib/terminal";
import { printError } from "~common/lib/error";
import { poolMap } from "~common/lib/async";
import { insertOnce } from "~common/lib/pgsql";
import { Counts } from "~common/lib/dev";
import {
    type Failure,
    collectFailures,
    finishRun,
    printFailures,
} from "~common/lib/report";
import type { ComplexValue } from "~common/lib/type";
import { readJSON } from "~common/lib/fs";
import { isComplexRecord } from "~common/lib/struct";

import garminSummarizedActivityDdlQuery
    from "~common/app/queries/garminSummarizedActivity.ddl.sql";
import garminSummarizedActivityInsertQuery
    from "~common/app/queries/garminSummarizedActivity.insert.sql";




// promise pool size (request parallelization)
const POOL_SIZE = 8;




/**
 * Process garmin summarized activities.
 */
export const processGarminSummaries: CliAction<{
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

        // fitness directory (inside extract directory)
        const fitnessDir = join(extractDir, exportDataStructure.fitnessDir);

        // summarized activity filenames
        const summaryFilenames =
            (await readdir(fitnessDir))
                .filter((f) => exportDataStructure.summaryFilePattern.test(f))
                .map((f) => join(fitnessDir, f));

        // ensure presence of summarized activity data table
        await db.none(sql(garminSummarizedActivityDdlQuery));

        // outcomes and failures (all summary files together)
        const stats: Counts = {};
        let failures: Failure[] = [];

        // process summaries file-by-file
        await map(summaryFilenames) (async (summaryFilename) => {

            info("processing: "); shoutnl(summaryFilename);

            // summary file contents (parsed)
            const summarizedActivitiesFile =
                await readJSON<ComplexValue[]>(summaryFilename);
            if (
                !isArray(summarizedActivitiesFile) ||
                summarizedActivitiesFile.length !== 1 ||
                !isComplexRecord(summarizedActivitiesFile[0]) ||
                !isArray(summarizedActivitiesFile[0].summarizedActivitiesExport)
            ) {
                throw new Error(`wrong structure: ${summaryFilename}`);
            }

            // array of summarized activities
            // (`summarizedActivitiesFile` contains array with one element
            // being an object with `summarizedActivitiesExport` key)
            const summarizedActivities =
                summarizedActivitiesFile[0].summarizedActivitiesExport;

            // insert entries into database (several at a time)
            info("number of entries: "); shoutnl(summarizedActivities.length);
            const results = await poolMap(
                summarizedActivities,
                async (summarizedActivity) => {

                    // data-check (malformed entries are counted, not inserted)
                    if (!isSummarizedActivity(summarizedActivity)) {
                        Counts.bump(stats, "malformed entry");
                        return;
                    }

                    // a duplicate is expected;
                    // any other database error is a failure
                    Counts.bump(stats, await insertOnce(() => db.one(
                        sql(garminSummarizedActivityInsertQuery),
                        summarizedActivityToSqlParams(
                            userShortId, summarizedActivity,
                        ),
                    )));

                },
                {
                    concurrency: POOL_SIZE,
                    onProgress: (done, total) => progress(done, total),
                },
            );
            infonl();

            failures = failures.concat(collectFailures(
                summarizedActivities,
                results,
                (_, index) => `${basename(summaryFilename)} #${index}`,
            ));

        });

        // summary
        Counts.print("summaries", stats);
        printFailures(failures);
        finishRun(failures.length);

    } catch (e) {
        printError(e);
        process.exit(1);
    }

    return;

};
