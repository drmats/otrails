/**
 * Otrails - trails, open.
 *
 * @license BSD-2-Clause
 * @copyright Mat. syntaxval. 2024-present
 */

import type { CliAction } from "~common/framework/actions";
import { printError } from "~common/lib/error";
import { oknl } from "~common/lib/terminal";
import { extractGarminData } from "~cli/actions/extractGarminData";
import { fetchGarminImages } from "~cli/actions/fetchGarminImages";
import { processFits } from "~cli/actions/processFits";
import { processGarminSummaries } from "~cli/actions/processGarminSummaries";
import { processTcxes } from "~cli/actions/processTcxes";




/**
 * Aggregate all Garmin user data processing actions.
 */
export const ingestGarminData: CliAction<{
    zipFileName?: string;
    userShortId?: string;
}> = async ({ zipFileName, userShortId }) => {

    try {

        await extractGarminData({ zipFileName, userShortId });
        await fetchGarminImages({ userShortId });
        await processGarminSummaries({ userShortId });
        await processTcxes({ userShortId });
        await processFits({ userShortId });

        oknl("ALL DONE");

    } catch (e) {
        printError(e);
        process.exit(1);
    }

    return;

};
