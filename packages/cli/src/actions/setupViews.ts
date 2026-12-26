/**
 * Otrails - trails, open.
 *
 * @license BSD-2-Clause
 * @copyright Mat. 2024-present
 */

import type { CliAction } from "~common/framework/actions";
import { useMemory } from "~cli/setup/memory";
import {
    createAutoSpinner,
    info,
    infonl,
    oknl,
    shout,
} from "~common/lib/terminal";
import { printError } from "~common/lib/error";

import garminTrackedActivityDdlQuery from "~common/app/queries/garminTrackedActivity.ddl.sql";
import tileCoverageDdlQuery from "~common/app/queries/tileCoverage.ddl.sql";
// import tileTrackBoundingCirclesQuery from "~common/app/queries/tileTrackBoundingCircles.ddl.sql";
import trackPropertiesQuery from "~common/app/queries/trackProperties.ddl.sql";




/**
 * Setup database views.
 */
export const setupViews: CliAction = async () => {

    const { db, sql } = useMemory();

    try {

        let spinner;

        info("setting up: "); shout("garmin views");
        info(" "); spinner = createAutoSpinner();
        await db.none(sql(garminTrackedActivityDdlQuery));
        spinner.dispose(); infonl();

        info("computing: "); shout("track properties");
        info(" "); spinner = createAutoSpinner();
        await db.none(sql(trackPropertiesQuery));
        spinner.dispose(); infonl();

        info("computing: "); shout("hulls, mvt coordinates and intersections");
        info(" "); spinner = createAutoSpinner();
        await db.none(sql(tileCoverageDdlQuery));
        spinner.dispose(); infonl();

        // info("computing: "); shout("track bounding circles");
        // info(" "); spinner = createAutoSpinner();
        // await db.none(sql(tileTrackBoundingCirclesQuery));
        // spinner.dispose(); infonl();

        oknl("DONE");

    } catch (e) {
        printError(e);
        process.exit(1);
    }

    return;

};
