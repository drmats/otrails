/**
 * Run reports:
 * - what failed in a batch of tasks
 * - what looked suspicious
 * - how a CLI action ends
 *
 * @module @xcmats/report
 * @license BSD-2-Clause
 * @copyright Mat. 2026-present
 */

import type { PoolMapResult } from "~common/lib/async";
import { getErrorMessage, printError } from "~common/lib/error";
import { info, infonl, oknl, shoutnl } from "~common/lib/terminal";




/**
 * How many entries of a report are printed (the rest is only counted).
 */
export const DEFAULT_PRINTED_ENTRIES = 10;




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
 * Print the number of `entries` and the first `limit` of them.
 */
export const printLimited = (
    title: string,
    entries: readonly string[],
    show: (entry: string) => void,
    limit: number,
): void => {
    info(`${title}: `); shoutnl(entries.length);
    entries.slice(0, limit).forEach(show);
    if (entries.length > limit) {
        info(` ...and ${entries.length - limit} more`); infonl();
    }
};




/**
 * Print the number of failures and the first `limit` of them.
 */
export const printFailures = (
    failures: readonly Failure[],
    limit: number = DEFAULT_PRINTED_ENTRIES,
): void => printLimited(
    "failed",
    failures.map(({ label, error }) => `${label}: ${getErrorMessage(error)}`),
    (entry) => printError(new Error(entry)),
    limit,
);




/**
 * Print a number of suspicious (but not failed) things
 * and the first `limit` of them.
 */
export const printSample = (
    title: string,
    entries: readonly string[],
    limit: number = DEFAULT_PRINTED_ENTRIES,
): void => printLimited(
    title,
    entries,
    (entry) => { info(`  ${entry}`); infonl(); },
    limit,
);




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
