/**
 * Dev. helpers (compile-time dependent).
 *
 * @module @xcmats/dev-lib
 * @license BSD-2-Clause
 * @copyright Mat. 2019-present
 */

import { info, shoutnl } from "~common/lib/terminal";




/**
 * Obtain compile-time-backed last commit author date.
 */
export const gitAuthorDate = (): string => {
    try {
        return process.env.GIT_AUTHOR_DATE ?? "dev";
    } catch {
        return "dev";
    }
};




/**
 * Obtain compile-time-backed last commit hash.
 */
export const gitVersion = (): string => {
    try {
        return process.env.GIT_VERSION ?? "dev";
    } catch {
        return "dev";
    }
};




/**
 * Counters type (name -> counter mapping).
 */
export type Counts = Record<string, number>;




/**
 * Counters functionality.
 */
export const Counts = {

    // bump counter by 1
    bump: (counts: Counts, key: string): void => {
        counts[key] = (counts[key] ?? 0) + 1;
    },

    // pretty-print counters
    print: (title: string, counts: Counts): void => {
        for (const [key, count] of Object.entries(counts)) {
            info(`${title} (${key}): `);
            shoutnl(count);
        }
    },
};
