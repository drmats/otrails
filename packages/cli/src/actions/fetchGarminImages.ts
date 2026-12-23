/**
 * Otrails - trails, open.
 *
 * @license BSD-2-Clause
 * @copyright Mat. 2024-present
 */

import { readdir, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { map } from "@xcmats/js-toolbox/async";
import { isArray, isString } from "@xcmats/js-toolbox/type";

import type { CliAction } from "~common/framework/actions";
import {
    activityImageToSqlParams,
    exportDataStructure,
    isActivityImage,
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
import { ensureDirectory, isFile, readJSON } from "~common/lib/fs";
import { get, collectData } from "~common/lib/http";
import { sha256 } from "~common/lib/uuid";

import garminImageDdlQuery from "~common/app/queries/garminImage.ddl.sql";
import garminImageInsertQuery from "~common/app/queries/garminImage.insert.sql";




// promise pool size (request parallelization)
const POOL_SIZE = 8;




/**
 * Image file naming helper.
 */
const imageFilename = (url: string, imageId?: string): string =>
    isString(imageId)
        ? [imageId, extname(url)].join("")
        : [sha256(url), extname(url)].join("");




/**
 * What an image metadata entry is called in a failure report.
 */
const describeEntry = (entry: ComplexValue): string =>
    isActivityImage(entry) ? entry.url : "malformed entry";




/**
 * Fetch all export-data images.
 */
export const fetchGarminImages: CliAction<{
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

        // image metadata filenames
        const imageMetaFilenames =
            (await readdir(fitnessDir))
                .filter((f) => exportDataStructure.imagesFilePattern.test(f))
                .map((f) => join(fitnessDir, f));

        // ensure presence of image data table
        await db.none(sql(garminImageDdlQuery));

        // ensure image files destination directory
        const imagesDir = join(extractDir, exportDataStructure.imagesDir);
        await ensureDirectory(imagesDir);

        // outcomes and failures (all metadata files together)
        const stats: Counts = {};
        let failures: Failure[] = [];

        // process file-by-file
        await map(imageMetaFilenames) (async (imageMetaFilename) => {

            info("processing: "); shoutnl(imageMetaFilename);

            // metadata file contents (parsed)
            const imageMetaFile =
                await readJSON<ComplexValue[]>(imageMetaFilename);
            if (!isArray(imageMetaFile)) {
                throw new Error(`wrong structure: ${imageMetaFilename}`);
            }

            // process entries (several at a time)
            info("number of entries: "); shoutnl(imageMetaFile.length);
            const results = await poolMap(
                imageMetaFile,
                async (imageEntry) => {

                    // data-check (malformed entries are counted, not processed)
                    if (!isActivityImage(imageEntry)) {
                        Counts.bump(stats, "malformed entry");
                        return;
                    }

                    // image file location, and whether it is already there
                    const imageFile = join(
                        imagesDir,
                        imageFilename(imageEntry.url, imageEntry.imageId),
                    );
                    const isImagePresent = await isFile(imageFile);

                    // download (only if the image file does not exist on disk)
                    const data = isImagePresent
                        ? undefined
                        : await collectData(await get(imageEntry.url));

                    // store file on disk first: metadata in the database
                    // implies the file (and a downloaded image survives
                    // a database failure)
                    if (data) await writeFile(imageFile, data);

                    // insert metadata into database (a duplicate is
                    // expected, any other database error is a failure)
                    const metadata = await insertOnce(() => db.one(
                        sql(garminImageInsertQuery),
                        activityImageToSqlParams(userShortId, imageEntry),
                    ));

                    Counts.bump(stats, `metadata ${metadata}`);
                    Counts.bump(stats, data ? "downloaded" : "already present");

                },
                {
                    concurrency: POOL_SIZE,
                    onProgress: (done, total) => progress(done, total),
                },
            );
            infonl();

            failures = failures.concat(
                collectFailures(imageMetaFile, results, describeEntry),
            );

        });

        // summary
        Counts.print("images", stats);
        printFailures(failures);
        finishRun(failures.length);

    } catch (e) {
        printError(e);
        process.exit(1);
    }

    return;

};
