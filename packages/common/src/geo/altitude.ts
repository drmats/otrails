/**
 * @license BSD-2-Clause
 * @copyright Mat. 2026-present
 */

import type { GeoidGrid } from "~common/geo/geoid";
import type { Point4D } from "~common/geo/type";




/**
 * Vertical datum of the altitude a given source (parser) reports:
 *   "ellipsoid" - height above the WGS84 ellipsoid
 *   "geoid"     - height above the EGM2008 geoid
 *
 * Decide per source with the start-point-vs-terrain test (do NOT guess).
 */
export type AltitudeDatum = "ellipsoid" | "geoid";




/**
 * Bring a raw track to the `track.simple` convention:
 * [lon, lat, height above the WGS84 ellipsoid (m), epoch ms] (EPSG:4979).
 *
 * Points with non-finite or out-of-range values are dropped (GPS dropouts,
 * missing altitude at the start of a recording, etc.). Callers should
 * reject tracks that end up with fewer than 2 points.
 */
export const toEllipsoidalTrack = (
    track: readonly Point4D[],
    datum: AltitudeDatum,
    grid: GeoidGrid,
): Point4D[] => {
    const out: Point4D[] = [];

    for (const [lon, lat, alt, t] of track) {
        if (
            !Number.isFinite(lon) || !Number.isFinite(lat) ||
            !Number.isFinite(alt) || !Number.isFinite(t) ||
            Math.abs(lon) > 180 || Math.abs(lat) > 90
        ) continue;

        // h = H + N
        const h = datum === "geoid" ? alt + grid.undulation(lon, lat) : alt;
        if (!Number.isFinite(h)) continue;

        out.push([lon, lat, h, t]);
    }

    return out;

};
