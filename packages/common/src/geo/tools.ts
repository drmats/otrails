/**
 * Otrails - trails, open.
 *
 * @license BSD-2-Clause
 * @copyright Mat. 2026-present
 */

import type { Point4D } from "~common/geo/type";




/**
 * Convert array of Point4D elements to Well-Known-Text of LINESTRING ZM.
 */
export const toLinestringZm = (points: readonly Point4D[]): string => [
    "LINESTRING ZM(",
    points.map(([x, y, h, t]) => `${x} ${y} ${h} ${t}`).join(", "),
    ")",
].join("");
