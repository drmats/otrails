/**
 * @license BSD-2-Clause
 * @copyright Mat. 2026-present
 */

import sharp, { type OutputInfo } from "sharp";
import { clamp } from "~common/lib/math";




/**
 * DEM tile: square raster of heights (metres, above the geoid).
 */
export type DemTile = {
    size: number;
    heights: Float32Array;
};




/**
 * Compute elevation in meters from RGB values
 */
export const decodeTerrariumRGB = (
    r: number,
    g: number,
    b: number,
): number =>
    r * 256.0 + g + b / 256.0 - 32768.0;




/**
 * Decode a Terrarium-encoded image (PNG/WebP, any square size).
 */
export const decodeTerrariumImage = async (
    bytes: Uint8Array,
): Promise<DemTile> => {
    const { data, info } =
        await sharp(Buffer.from(bytes))
            .removeAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true }) as {
                data: Uint8Array;
                info: OutputInfo;
            };

    if (info.width !== info.height || info.channels !== 3) {
        throw new Error(
            "unexpected tile shape: " +
            `${info.width}x${info.height}x${info.channels}`,
        );
    }

    const heights = new Float32Array(info.width * info.height);

    for (let i = 0; i < heights.length; i += 1) {
        heights[i] = decodeTerrariumRGB(
            data[3 * i],
            data[3 * i + 1],
            data[3 * i + 2],
        );
    }

    return { size: info.width, heights };
};




/**
 * Bilinear interpolation inside a tile.
 * Pixel centres at +0.5.
 * Samples at the tile edge are clamped to the edge pixels.
 */
export const sampleDemTile = (
    tile: DemTile,
    u: number,
    v: number,
): number => {
    const max = tile.size - 1;
    const uc = clamp(u, 0, max);
    const vc = clamp(v, 0, max);
    const x0 = Math.floor(uc);
    const y0 = Math.floor(vc);
    const x1 = Math.min(x0 + 1, max);
    const y1 = Math.min(y0 + 1, max);
    const tx = uc - x0;
    const ty = vc - y0;
    const at = (x: number, y: number): number =>
        tile.heights[y * tile.size + x];
    return (
        at(x0, y0) * (1 - tx) * (1 - ty) +
        at(x1, y0) * tx * (1 - ty) +
        at(x0, y1) * (1 - tx) * ty +
        at(x1, y1) * tx * ty
    );
};
