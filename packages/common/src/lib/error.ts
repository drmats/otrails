/**
 * Error handling.
 *
 * @module @xcmats/error
 * @license BSD-2-Clause
 * @copyright Mat. 2024-present
 */

import { range } from "@xcmats/js-toolbox/array";

import { err, infonl, shoutnl, warn } from "~common/lib/terminal";




/**
 * Extract error message from an error object.
 */
export const getErrorMessage = (e: unknown): string =>
    e instanceof Error ? e.message : String(e);




/**
 * Try error pretty-printing (terminal).
 */
export const printError = (e: unknown, indent = 0): void => {
    const spaces = range(indent).map(() => "    ").join("");

    if (indent === 0) { infonl(); err("ERROR"); warn(": "); }

    if (e instanceof AggregateError) {
        if (indent === 0) shoutnl();
        e.errors.forEach((e) => printError(e, indent + 1));
    } else {
        shoutnl(`${spaces}${getErrorMessage(e)}`);
    }

    if (indent === 0) infonl();
};




/**
 * Anything thrown, as an `Error`.
 */
export const asError = (e: unknown): Error =>
    e instanceof Error ? e : new Error(getErrorMessage(e));
