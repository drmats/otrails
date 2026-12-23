/**
 * Node pgsql utilities.
 *
 * @module @xcmats/node-pg-sql-utils
 * @license BSD-2-Clause
 * @copyright Mat. 2019-present
 */

import pgPromise, { QueryFile } from "pg-promise";

import type { FreeFormRecord } from "~common/lib/type";




/**
 * Form a database connection string based on property object.
 */
export const buildPgConnectionString = (opts: {
    user: string;
    pass: string;
    host: string;
    name: string;
}): string => {
    return `postgres://${opts.user}:${opts.pass}@${opts.host}/${opts.name}`;
};




/**
 * QueryFiles linking helper with memoization.
 */
export const sqlMemo = (): ((file: string) => QueryFile) => {
    const qfs: FreeFormRecord<QueryFile> = {};
    return (filePath) => {
        const candidate = qfs[filePath];
        if (typeof candidate === "undefined") {
            const newQueryFile = new QueryFile(filePath, { minify: true });
            qfs[filePath] = newQueryFile;
            return newQueryFile;
        }
        return candidate;
    };
};




/**
 * `errors` - a property of the default export, not a named export.
 */
const { QueryResultError, queryResultErrorCode } = pgPromise.errors;




/**
 * PostgreSQL error code: unique_violation.
 */
export const UNIQUE_VIOLATION = "23505";




/**
 * Is `e` what an insert of an already existing row looks like?
 * - `INSERT ... RETURNING *` hitting a unique index fails with a database
 *   error (code 23505)
 * - `INSERT ... ON CONFLICT DO NOTHING RETURNING *` run with `db.one`
 *   returns no row, which `db.one` reports as `QueryResultError` (no data)
 *
 * Any other error (null violation, syntax error, lost connection, ...)
 * is not a duplicate.
 */
export const isDuplicateError = (e: unknown): boolean =>
    (
        e instanceof QueryResultError &&
        e.code === queryResultErrorCode.noData
    ) || (
        typeof e === "object" && e !== null &&
        "code" in e && e.code === UNIQUE_VIOLATION
    );




/**
 * Outcome of `insertOnce` (also usable as a `Counts` key).
 */
export type InsertOutcome = "inserted" | "duplicate";




/**
 * Run an `insert` (a query returning the inserted row with `db.one`).
 * A duplicate is an expected outcome, not an error. Every other failure
 * is rethrown unchanged.
 */
export const insertOnce = async (
    insert: () => Promise<unknown>,
): Promise<InsertOutcome> => {
    try {
        await insert();
        return "inserted";
    } catch (e) {
        if (isDuplicateError(e)) return "duplicate";
        throw e;
    }
};
