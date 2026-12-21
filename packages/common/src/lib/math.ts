/**
 * Various math utilities.
 *
 * @module @xcmats/math
 * @license BSD-2-Clause
 * @copyright Mat. 2026-present
 */

import { average } from "@xcmats/js-toolbox/math";
import { isNumber } from "@xcmats/js-toolbox/type";




/**
 * Modulo (a `mod` b).
 */
export const mod = (a: number, b: number): number =>
    ((a % b) + b) % b;




/**
 * Fit `v` in a [`lo`, `hi`] range.
 */
export const clamp = (v: number, lo: number, hi: number): number =>
    Math.min(Math.max(v, lo), hi);




/**
 * Precise name - arithmetic mean.
 */
export const mean = average;




/**
 * Ascending copy (the input is not mutated).
 */
const sorted = (v: readonly number[]): number[] =>
    [...v].sort((a, b) => a - b);




/**
 * Arithmetic median.
 */
export const median = (v: readonly number[]): number => {
    const s = sorted(v);
    const m = s.length >> 1;
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};




/**
 * Nearest-rank (lower) quantile.
 */
export const quantile = (v: readonly number[], p: number): number => {
    const s = sorted(v);
    return s[Math.floor(clamp(p, 0, 1) * (s.length - 1))];
};




/**
 * Positive number from a number or a numeric string (or the fallback).
 */
export const positiveNumber = (v: unknown, fallback: number): number => {
    const n = typeof v === "string" ? Number(v) : v;
    return isNumber(n) && n > 0 ? n : fallback;
};
