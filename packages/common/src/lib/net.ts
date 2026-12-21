/**
 * Network utilities.
 *
 * @module @xcmats/net
 * @license BSD-2-Clause
 * @copyright Mat. 2026-present
 */

import { delay } from "@xcmats/js-toolbox/async";
import { isBoolean } from "@xcmats/js-toolbox/type";
import { timeUnit } from "@xcmats/js-toolbox/utils";

import { getErrorMessage } from "~common/lib/error";
import type { FreeFormRecord } from "~common/lib/type";
import { isPlainRecord } from "~common/lib/struct";




/**
 * Parse content-length header (assume its errorneus content).
 *
 * @function parseContentLength
 * @param cl content length string (candidate)
 * @returns parsed content length (or 0)
 */
export const parseContentLength = (cl?: string): number => {
    try { return parseInt(cl ?? "0", 10); }
    catch { return 0; }
};




/**
 * Headers record - one-level-deep object consisiting of strings and numbers.
 */
export type HeadersRecord = FreeFormRecord<string | number>;




/**
 * Headers record - type predicate.
 */
export const isHeadersRecord = (c: unknown): c is HeadersRecord =>
    isPlainRecord(c) && Object.values(c).every((v) => !isBoolean(v));




/**
 * Firefox headers.
 */
export const browserRequestHeaders = (): HeadersRecord => ({
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64; rv:125.0) Gecko/20100101 Firefox/125.0",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.5",
    "Pragma": "no-cache",
    "Cache-Control": "no-cache",
});




/**
 * Argument shape for `fetchBytes` function.
 */
export type FetchBytesInit = {

    // fetch destination
    url: string;

    // request method (default: GET)
    method?: string;

    // additional headers to put to request
    headers?: HeadersInit;

    // per-request timeout (default: 5 s)
    timeout?: number;

    // retries on network errors, 408, 429 and 5xx (default: 3)
    retries?: number;

    // http statuses meaning "no data" (default: 404, 410)
    missingStatuses?: readonly number[];

};




/**
 * Make a request and return response as an array of bytes.
 * Can do retires (3 by default).
 * New/portable version of node-only `~common/lib/http` httpGet/collectData.
 */
export const fetchBytes = async (
    {
        url,
        method,
        headers,
        timeout = 5 * timeUnit.second,
        retries = 3,
        missingStatuses = [404, 410],
    }: FetchBytesInit,
): Promise<Uint8Array | null> => {
    let attempt = 0;

    for (;;) {
        let retry = true;

        try {

            const response = await fetch(
                url,
                { method, headers, signal: AbortSignal.timeout(timeout) },
            );
            if (missingStatuses.includes(response.status)) return null;
            if (response.ok) {
                return new Uint8Array(await response.arrayBuffer());
            }
            retry =
                response.status >= 500 ||
                response.status === 408 ||
                response.status === 429;
            throw new Error(`HTTP ${response.status}`);

        } catch (e) {
            if (!retry || attempt >= retries) {
                throw new Error(`${url}: ${getErrorMessage(e)}`);
            }
            await delay(250 * 2 ** attempt);
        }

        attempt += 1;
    }
};
