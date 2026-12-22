/**
 * Asynchronous utilities.
 *
 * @module @xcmats/struct
 * @license BSD-2-Clause
 * @copyright Mat. 2023-present
 */

import { createMutex, promisePool } from "@xcmats/js-toolbox/async";

import { asError } from "~common/lib/error";




/**
 * Simple, promise-based cache. Ensure passed `f` is invoked once:
 * - first call to `cached(f)` actually invokes `f`
 * - all subsequent calls to `cached(f)` returns cache contents
 * - next call after `cached(f).reset()` call actually invokes `f` (again)
 */
export const cached = <T>(f: () => Promise<T>): {
    (): Promise<T>;
    reset: () => void;
} => {
    const cache = { m: createMutex<T>(), invoked: false };
    const aux = () => {
        if (!cache.invoked) {
            f().then(cache.m.resolve).catch(cache.m.reject);
            cache.invoked = true;
        }
        return cache.m.lock();
    };
    const reset = () => {
        if (cache.invoked) {
            cache.m = createMutex<T>();
            cache.invoked = false;
        }
    };
    return Object.assign(aux, { reset });
};




/**
 * Outcome of a single `poolMap` task:
 * - `fulfilled` - the task resolved with `value`
 * - `rejected`  - the task threw (`reason`)
 * - `skipped`   - the task was never started (`failFast` stopped the run)
 */
export type PoolMapResult<R> =
    | { status: "fulfilled"; value: R }
    | { status: "rejected"; reason: unknown }
    | { status: "skipped" };




/**
 * `poolMap` options.
 */
export type PoolMapOptions<I> = {

    // maximum number of tasks in flight
    concurrency: number;

    // the first failure stops starting new tasks
    // (tasks already in flight are awaited, the rest is reported as `skipped`)
    failFast?: boolean;

    // called after each task settles (whether it succeeded or failed):
    // number of settled tasks so far, number of all tasks, the item
    // the task was run for. intended for progress bars
    onProgress?: (completed: number, total: number, item: I) => void;

};




/**
 * Run `task` for every item with at most `concurrency` tasks in flight.
 * A finished task frees its slot immediately (a slow task never holds back
 * the others).
 *
 * Returns the outcomes in the order of `items`. Failures of tasks are
 * values (`rejected`), never exceptions: a task rejecting inside a
 * `promisePool` slot that has not been raced yet is an unhandled
 * rejection. Use `throwIfRejected` when a failure should be an exception.
 *
 * The returned promise itself rejects only on a programming error:
 * invalid `concurrency`, or `onProgress` throwing (which also stops
 * starting new tasks).
 */
export const poolMap = async <I, R>(
    items: readonly I[],
    task: (item: I, index: number) => Promise<R>,
    options: PoolMapOptions<I>,
): Promise<PoolMapResult<R>[]> => {

    const { concurrency, failFast = false, onProgress } = options;
    if (!Number.isInteger(concurrency) || concurrency < 1) {
        throw new RangeError(`poolMap: invalid concurrency (${concurrency})`);
    }

    const results = items.map((): PoolMapResult<R> => ({ status: "skipped" }));
    const pool = promisePool<void>(concurrency);
    const state: { stopped: boolean; completed: number; hookFailure?: Error } =
        { stopped: false, completed: 0 };

    // a settled task is reported to `onProgress`
    const settled = (item: I): void => {
        state.completed += 1;
        try {
            onProgress?.(state.completed, items.length, item);
        } catch (e) {
            state.hookFailure ??= asError(e);
            state.stopped = true;
        }
    };

    for (const [index, item] of items.entries()) {
        if (state.stopped) break;
        await pool.exec(async () => {
            if (state.stopped) return;
            try {
                results[index] = {
                    status: "fulfilled",
                    value: await task(item, index),
                };
            } catch (reason) {
                results[index] = { status: "rejected", reason };
                state.stopped ||= failFast;
            }
            settled(item);
        });
    }

    // tasks still "in flight"
    await pool.finish();

    if (state.hookFailure) throw state.hookFailure;

    return results;

};




/**
 * Throw the first (in input order) failure of a `poolMap` run, if any.
 */
export const throwIfRejected = (
    results: readonly PoolMapResult<unknown>[],
): void => {
    for (const result of results) {
        if (result.status === "rejected") throw asError(result.reason);
    }
};
