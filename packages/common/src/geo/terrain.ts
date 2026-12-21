/**
 * @license BSD-2-Clause
 * @copyright Mat. 2026-present
 */

import { throwIfRejected, poolMap } from "~common/lib/async";

import { getErrorMessage } from "~common/lib/error";
import { distinctTiles, tileOf } from "~common/mbtiles/math";
import type { Point2D } from "~common/geo/type";
import {
    type DemTile,
    decodeTerrariumImage,
    sampleDemTile,
} from "~common/geo/terrarium";
import { fetchBytes } from "~common/lib/net";




/**
 * Terrain ZXY source configuration.
 */
export type TerrainSourceInit = {

    // source name (reported, used in cache keys)
    name: string;

    // finest zoom the source serves anywhere (upper bound for coverage search)
    maxZoom: number;

    // url template with {z}, {x} and {y} placeholders
    urlTemplate: string;

};




/**
 * Terrain source.
 *
 * `fetchTile` semantics:
 *   - resolves to a tile when the tile exists,
 *   - resolves to `null` when the source definitively has no such tile
 *     (no coverage),
 *   - throws `TerrainUnavailableError` for anything else (network errors,
 *     timeouts, 5xx, undecodable data) - the answer is *unknown*.
 */
export type TerrainSource =
    & Omit<TerrainSourceInit, "urlTemplate">
    & {
        // decoded height-tile fetcher
        fetchTile: (
            z: number,
            x: number,
            y: number,
        ) => Promise<DemTile | null>;
    };




/**
 * The terrain source could not give a definitive answer
 * (as opposed to "no coverage"). Retrying later may succeed.
 */
export class TerrainUnavailableError extends Error {

    readonly source: string;

    constructor (source: string, message: string) {
        super(`[${source}] ${message}`);
        this.name = "TerrainUnavailableError";
        this.source = source;
    }

}




/**
 * Terrarium-encoded tiles served over HTTP (ZXY url template).
 */
export const createTerrainSource = (
    {
        name,
        maxZoom,
        urlTemplate,
    }: TerrainSourceInit,
): TerrainSource => ({
    name,
    maxZoom,
    fetchTile: async (z, x, y) => {
        try {
            const bytes = await fetchBytes({
                url: urlTemplate
                    .replace("{z}", String(z))
                    .replace("{x}", String(x))
                    .replace("{y}", String(y)),
            });
            if (bytes) {
                return await decodeTerrariumImage(bytes);
            }
        } catch (e) {
            throw new TerrainUnavailableError(name, getErrorMessage(e));
        }
        return null;
    },
});




/**
 * A terrain source together with the finest zoom level
 * that is available at a given place.
 */
export type TerrainLocation = {

    // terrain source created with `createTerrariumSource`
    source: TerrainSource;

    // finest zoom level available for requested location
    zoom: number;
};




/**
 * Options for `createTerrainSampler` factory function.
 */
export type TerrainSamplerOptions = {

    // coarsest zoom level that is still accepted as terrain data
    // (default: 10 - coarser data is too smooth to be useful)
    minZoom?: number;

    // parallel tile downloads in `prefetch` (default: 6)
    prefetchConcurrency?: number;

};




/**
 * Terrain sampler over a prioritised list of sources.
 */
export type TerrainSampler = {

    // coarsest accepted zoom level
    minZoom: number;

    // first source (in priority order) covering the location, with the
    // finest zoom available there; `null` if every configured source
    // definitively has no coverage. throws `TerrainUnavailableError`
    // if no source gave data and at least one could not be reached
    locate: (lon: number, lat: number) => Promise<TerrainLocation | null>;

    // terrain height (m) at a location (`undefined` - no data); looks at
    // `zoom` (default: the located zoom) and falls back to coarser tiles
    elevation: (
        location: TerrainLocation,
        lon: number,
        lat: number,
        zoom?: number,
    ) => Promise<number | undefined>;

    // download all tiles needed for the points at a zoom level
    prefetch: (
        location: TerrainLocation,
        points: readonly Point2D[],
        zoom: number,
    ) => Promise<void>;

};




/**
 * Create terrain sampler over a prioritised list of sources.
 *
 * Holds an in-memory tile memo for the lifetime of the sampler
 * (including "no such tile" answers).
 */
export const createTerrainSampler = (
    sources: readonly TerrainSource[],
    {
        minZoom = 10,
        prefetchConcurrency = 6,
    }: TerrainSamplerOptions = {},
): TerrainSampler => {
    const tilesMap = new Map<string, Promise<DemTile | null>>();

    // cached get-tile
    const getTile = (
        source: TerrainSource,
        z: number, x: number, y: number,
    ): Promise<DemTile | null> => {
        const key = `${source.name}/${z}/${x}/${y}`;
        let tile = tilesMap.get(key);
        if (!tile) {
            tile = source.fetchTile(z, x, y);
            tilesMap.set(key, tile);
        }
        return tile;
    };

    // check the existence of tile for a specific location
    // (the tile is being fetched in the process)
    const exists = async (
        source: TerrainSource,
        lon: number, lat: number, zoom: number,
    ): Promise<boolean> => {
        const t = tileOf(lon, lat, zoom);
        return t ? (await getTile(source, zoom, t.x, t.y)) !== null : false;
    };

    // finest zoom in [minZoom, maxZoom] having a tile at the location
    // (binary search: if a tile exists, so do all of its ancestors)
    const finestZoom = async (
        source: TerrainSource,
        lon: number, lat: number,
    ): Promise<number | undefined> => {
        let lo = minZoom;
        let hi = source.maxZoom;
        if (lo > hi || !(await exists(source, lon, lat, lo))) return undefined;
        while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            if (await exists(source, lon, lat, mid)) lo = mid;
            else hi = mid - 1;
        }
        return lo;
    };

    return {

        minZoom,

        locate: async (lon, lat) => {
            let unavailable: TerrainUnavailableError | undefined;
            for (const source of sources) {
                try {
                    const zoom = await finestZoom(source, lon, lat);
                    if (zoom !== undefined) return { source, zoom };
                } catch (e) {
                    if (!(e instanceof TerrainUnavailableError)) throw e;
                    unavailable ??= e;
                }
            }
            // nothing usable and something was unreachable: the answer is
            // unknown, not "no coverage"
            if (unavailable) throw unavailable;
            return null;
        },

        elevation: async (location, lon, lat, zoom = location.zoom) => {
            for (
                let z = Math.min(zoom, location.source.maxZoom);
                z >= minZoom;
                z -= 1
            ) {
                const t = tileOf(lon, lat, z);
                if (!t) return undefined;
                const tile = await getTile(location.source, z, t.x, t.y);
                if (tile) {
                    return sampleDemTile(
                        tile,
                        (t.xt - t.x) * tile.size - 0.5,
                        (t.yt - t.y) * tile.size - 0.5,
                    );
                }
            }
            return undefined;
        },

        prefetch: async (location, points, zoom) => {
            const z = Math.min(zoom, location.source.maxZoom);
            throwIfRejected(await poolMap(
                distinctTiles(points, z),
                ([x, y]) => getTile(location.source, z, x, y),
                { concurrency: prefetchConcurrency, failFast: true },
            ));
        },

    };
};
