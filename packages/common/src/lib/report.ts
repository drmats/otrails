/**
 * Run reports: what failed in a batch of tasks and how a CLI action ends.
 *
 * @module @xcmats/report
 * @license BSD-2-Clause
 * @copyright Mat. 2026-present
 */

import type { PoolMapResult } from "~common/lib/async";
import { getErrorMessage, printError } from "~common/lib/error";
import { info, infonl, oknl, shoutnl } from "~common/lib/terminal";




/**
 * How many failures are printed (the rest is only counted).
 */
const DEFAULT_PRINTED_FAILURES = 10;




/**
 * A failed task: what it was working on and what went wrong.
 */
export type Failure = { label: string; error: unknown };




/**
 * Failures of a `poolMap` run, labelled with `label(item, index)`.
 */
export const collectFailures = <I>(
    items: readonly I[],
    results: readonly PoolMapResult<unknown>[],
    label: (item: I, index: number) => string,
): Failure[] =>
        results.flatMap((result, index) =>
            result.status === "rejected"
                ? [{ label: label(items[index], index), error: result.reason }]
                : [],
        );




/**
 * Print the number of failures and the first `limit` of them.
 */
export const printFailures = (
    failures: readonly Failure[],
    limit: number = DEFAULT_PRINTED_FAILURES,
): void => {
    info("failed: "); shoutnl(failures.length);
    failures.slice(0, limit).forEach(({ label, error }) => {
        printError(new Error(`${label}: ${getErrorMessage(error)}`));
    });
    if (failures.length > limit) {
        info(` ...and ${failures.length - limit} more`); infonl();
    }
};




/**
 * End of a CLI action: "DONE" if nothing failed, a non-zero exit code
 * of the process otherwise.
 */
export const finishRun = (failureCount: number): void => {
    if (failureCount > 0) {
        process.exitCode = 1;
    } else {
        oknl("DONE");
    }
};
