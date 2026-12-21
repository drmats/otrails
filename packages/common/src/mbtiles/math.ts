/**
 * @license BSD-2-Clause
 * @copyright Mat. 2024-present
 */

import type {
    MBTileCoords,
    MBTileFracCoords,
} from "~common/mbtiles/type";
import { clamp } from "~common/lib/math";
import {
    MERCATOR_MAX_LAT,
    WEB_MERCATOR_HALF_WORLD,
    mercatorX,
    mercatorY,
} from "~common/geo/mercator";
import { type Point2D } from "~common/geo/type";




/**
 * Flip tile Y coordinate (convert from ZXY to TMS-ZXY and vice-versa).
 *
 * @see https://github.com/mapbox/mbtiles-spec/blob/master/1.3/spec.md#content-1
 * @see https://wiki.osgeo.org/wiki/Tile_Map_Service_Specification#TileMap_Diagram
 */
export const zxytms = <T extends MBTileCoords>(t: T): T => ({
    ...t,
    y: 2**t.z - 1 - t.y,
});




/**
 * Tile containing a location (and the fractional tile coordinates).
 */
export const tileOf = (
    lon: number,
    lat: number,
    zoom: number,
): MBTileFracCoords | undefined => {
    if (!Number.isFinite(lon) || !Number.isFinite(lat)) return undefined;
    if (Math.abs(lat) > MERCATOR_MAX_LAT) return undefined;

    const n = 2 ** zoom;
    const xt = (mercatorX(lon) + WEB_MERCATOR_HALF_WORLD)
        / (2 * WEB_MERCATOR_HALF_WORLD) * n;
    const yt = (WEB_MERCATOR_HALF_WORLD - mercatorY(lat))
        / (2 * WEB_MERCATOR_HALF_WORLD) * n;

    return {
        z: zoom,
        x: clamp(Math.floor(xt), 0, n - 1),
        y: clamp(Math.floor(yt), 0, n - 1),
        xt,
        yt,
    };
};




/**
 * List of distinct tiles [x, y] covering a set of [lon, lat] points
 * at a given zoom level.
 */
export const distinctTiles = (
    points: readonly Point2D[],
    zoom: number,
): Point2D[] => {
    const seen = new Set<string>();
    const tiles: Point2D[] = [];

    for (const [lon, lat] of points) {
        const t = tileOf(lon, lat, zoom);
        if (!t) continue;
        const key = `${t.x}/${t.y}`;
        if (seen.has(key)) continue;
        seen.add(key);
        tiles.push([t.x, t.y]);
    }

    return tiles;
};
