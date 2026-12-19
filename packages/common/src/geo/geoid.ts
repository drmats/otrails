/**
 * Otrails - trails, open.
 *
 * @license BSD-2-Clause
 * @copyright Mat. 2026-present
 */

import { fromFile } from "geotiff";

import { clamp, mod } from "~common/lib/math";




/**
 * Geoid undulation sampler.
 *
 * N = height of the geoid above the WGS84 ellipsoid (metres), so:
 *   H (above geoid) = h (above ellipsoid) - N
 *   h (above ellipsoid) = H (above geoid) + N
 */
export type GeoidGrid = {
    undulation: (lon: number, lat: number) => number;
};




/**
 * Read the whole global grid into memory (the 2.5' EGM2008 grid from
 * proj-data is 8640 x 4321 float32) and return a bilinear sampler.
 * Works for any lon/lat (longitude wraps around the globe, latitude is
 * clamped at the poles).
 */
const readGeoidGrid = async (path: string): Promise<GeoidGrid> => {
    const geoTIFF = await fromFile(path);
    const image = await geoTIFF.getImage();
    const width = image.getWidth();
    const height = image.getHeight();
    const [originX = NaN, originY = NaN] = image.getOrigin();
    const [resX = NaN, resY = NaN] = image.getResolution();
    const dx = Math.abs(resX);
    const dy = Math.abs(resY);

    // fail fast on anything this sampler does not understand
    if (!(dx > 0 && dy > 0) || resY >= 0) {
        throw new Error("Geoid grid: expected a north-up grid.");
    }
    if (Math.abs(width * dx - 360) > 1e-6) {
        throw new Error(
            "Geoid grid: expected global longitude coverage, " +
            `got ${width * dx} deg.`,
        );
    }

    // GTRasterTypeGeoKey: 1 = PixelIsArea (default), 2 = PixelIsPoint.
    // origin refers to the corner of pixel (0,0) for PixelIsArea
    // and to the centre of pixel (0,0) for PixelIsPoint
    const shift = image.getGeoKeys()?.GTRasterTypeGeoKey === 2 ? 0 : 0.5;

    const rasters = await image.readRasters({ samples: [0] });
    const data = rasters[0];
    const at = (col: number, row: number): number => data[row * width + col];

    return {
        undulation: (lon, lat) => {
            // column: wraps around the globe
            const fx = (lon - originX) / dx - shift;
            const fx0 = Math.floor(fx);
            const tx = fx - fx0;
            const c0 = mod(fx0, width);
            const c1 = (c0 + 1) % width;

            // row: clamped at the poles
            const fy = (originY - lat) / dy - shift;
            const r0 = clamp(Math.floor(fy), 0, height - 2);
            const ty = clamp(fy - r0, 0, 1);
            const r1 = r0 + 1;

            return (
                at(c0, r0) * (1 - tx) * (1 - ty) +
                at(c1, r0) * tx * (1 - ty) +
                at(c0, r1) * (1 - tx) * ty +
                at(c1, r1) * tx * ty
            );
        },
    };

};




/**
 * Geoid grid cache.
 */
let gridCache: { path: string; grid: Promise<GeoidGrid> } | undefined;




/**
 * Load the geoid grid once per process (subsequent calls with the same
 * path return the same sampler).
 */
export const loadGeoidGrid = (path: string): Promise<GeoidGrid> => {
    if (gridCache?.path === path) return gridCache.grid;
    const grid = readGeoidGrid(path);
    gridCache = { path, grid };
    return grid;
};
