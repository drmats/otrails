/**
 * @license BSD-2-Clause
 * @copyright Mat. 2026-present
 */

import type { GeoidGrid } from "~common/geo/geoid";
import type { Point4D } from "~common/geo/type";




/**
 * EPSG:3857 sphere radius (m).
 */
export const EPSG_3857_R = 6378137;




/**
 * Half of the web mercator world extent (m).
 */
export const WEB_MERCATOR_HALF_WORLD = Math.PI * EPSG_3857_R;




/**
 * Web mercator latitude limit (deg).
 */
export const MERCATOR_MAX_LAT = 85.0511287798066;




/**
 * Longitudal projection.
 */
export const mercatorX = (lon: number): number =>
    EPSG_3857_R * lon * Math.PI / 180;




/**
 * Latitudal projection.
 */
export const mercatorY = (lat: number): number =>
    EPSG_3857_R * Math.log(Math.tan(Math.PI / 4 + lat * Math.PI / 360));




/**
 * ...
 */
export type MercatorLineResult =
    | { ok: true; points: Point4D[] }
    | { ok: false; reason: "too-short" | "latitude" | "antimeridian" };




/**
 * Derive a EPSG:3857+3855 geometry (Terrarium) from a EPSG:4979 one.
 *
 * Input: [lon, lat, height above the WGS84 ellipsoid, epoch ms] (EPSG:4979).
 * Output height: H = h - N(lon, lat) (above the EGM2008 geoid).
 *
 * Tracks that cannot be represented in web mercator are reported:
 *   - any vertex beyond +/-85.0511 deg latitude,
 *   - tracks crossing the antimeridian (x would jump by the whole world).
 */
export const deriveMercatorLine = (
    track: readonly Point4D[],
    grid: GeoidGrid,
): MercatorLineResult => {
    if (track.length < 2) return { ok: false, reason: "too-short" };

    const points: Point4D[] = [];
    let prevLon: number | undefined;

    for (const [lon, lat, h, t] of track) {
        if (Math.abs(lat) > MERCATOR_MAX_LAT) {
            return { ok: false, reason: "latitude" };
        }
        if (prevLon !== undefined && Math.abs(lon - prevLon) > 180) {
            return { ok: false, reason: "antimeridian" };
        }
        prevLon = lon;
        points.push([
            mercatorX(lon),
            mercatorY(lat),
            h - grid.undulation(lon, lat),
            t,
        ]);

    }

    return { ok: true, points };
};
