/**
 * Basic math utilities.
 *
 * @module @xcmats/math
 * @license BSD-2-Clause
 * @copyright Mat. 2026-present
 */




/**
 * Modulo (a `mod` b).
 */
export const mod = (a: number, b: number): number => ((a % b) + b) % b;




/**
 * Fit `v` in a [`lo`, `hi`] range.
 */
export const clamp = (v: number, lo: number, hi: number): number =>
    Math.min(Math.max(v, lo), hi);
