/**
 * Otrails - trails, open.
 *
 * @license BSD-2-Clause
 * @copyright Mat. 2024-present
 */

import { rename } from "node:fs/promises";
import { join } from "node:path";
import zlib from "node:zlib";
import { promisify } from "node:util";
import BetterSqlite3 from "better-sqlite3";
import { isString } from "@xcmats/js-toolbox/type";

import type { CliAction } from "~common/framework/actions";
import { useMemory } from "~cli/setup/memory";
import { info, infonl, progress, shoutnl } from "~common/lib/terminal";
import { printError } from "~common/lib/error";
import { poolMap } from "~common/lib/async";
import { Counts } from "~common/lib/dev";
import {
    type Failure,
    collectFailures,
    finishRun,
    printFailures,
    printSample,
} from "~common/lib/report";
import { setPragmas } from "~common/sqlite/lib";
import type { MBTileCoords } from "~common/mbtiles/type";
import {
    ensureSchema,
    metaInserter,
    tileInserter,
    tileLabel,
} from "~common/mbtiles/lib";
import { isoNow } from "~common/lib/time";
import { TILES_MAX_ZOOM } from "~common/app/config";

import tileMvtEnvelopesGetQuery from "~common/app/queries/tileMvtEnvelopes.get.sql";
import tileMvtGetQuery from "~common/app/queries/tileMvt.get.sql";




// promise pool size (request parallelization)
const POOL_SIZE = 8;




/**
 * Bake mbtiles.
 */
export const bakeTiles: CliAction = async () => {

    const { db, sql, vars } = useMemory();

    // extract process configuration variables
    const { tilesDir } = vars;

    try {

        // check variables validity
        if (!isString(tilesDir)) {
            throw new Error("Missing or malformed [tilesDir] variable.");
        }

        // mbtiles destination file name
        const target = join(
            tilesDir,
            `otrails-${isoNow().replace(/[-:.]/g, "").slice(0, 15)}.mbtiles`,
        );

        // name of a partially baked file (the extension stays valid)
        const partialTarget = target.replace(/\.mbtiles$/, ".partial.mbtiles");

        // mbtiles destination database
        const filedb = new BetterSqlite3(target);

        // baking outcomes (all zoom levels together)
        const stats: Counts = {};
        const emptyTiles: MBTileCoords[] = [];
        let failures: Failure[] = [];
        let aborted = true;

        try {

            // sqlite pragmas
            setPragmas(filedb);

            // mbtiles schema
            ensureSchema(filedb);
            const insertMeta = metaInserter(filedb);
            insertMeta({ name: "name", value: "otrails-tracktiles" });
            insertMeta({ name: "description", value: "https://wchmurach.com.pl/" });
            insertMeta({ name: "version", value: "1" });
            insertMeta({ name: "type", value: "overlay" });
            insertMeta({ name: "bounds", value: "-180.0,-85.0,180.0,85.0" });
            insertMeta({ name: "center", value: "16.2072538,50.6707772,14" });
            insertMeta({ name: "minzoom", value: "0" });
            insertMeta({ name: "maxzoom", value: String(TILES_MAX_ZOOM) });
            insertMeta({ name: "generator", value: "otrails-cli" });
            insertMeta({ name: "format", value: "pbf" });
            insertMeta({ name: "scheme", value: "tms" });
            insertMeta({
                name: "json",
                value: JSON.stringify({
                    vector_layers: [
                        {
                            "id": "otrails-track",
                            "description": "Recorded track.",
                            "minzoom": 0,
                            "maxzoom": TILES_MAX_ZOOM,
                            "fields": {
                                "activity_type": "String",
                                "user_short_id": "String",
                                "begin_timestamp": "String",
                                "track_name": "String",
                            },
                        },
                        {
                            "id": "otrails-track-profile",
                            "description": [
                                "Elevation/time profile of a recorded track:",
                                "x = altitude in centimetres over EGM2008,",
                                "y = seconds since base_timestamp.",
                            ].join(" \n"),
                            "minzoom": 0,
                            "maxzoom": TILES_MAX_ZOOM,
                            "fields": {
                                "activity_type": "String",
                                "user_short_id": "String",
                                "base_timestamp": "Integer",
                            },
                        },
                        {
                            "id": "otrails-track-start",
                            "description": "Recorded track start point.",
                            "minzoom": 0,
                            "maxzoom": TILES_MAX_ZOOM,
                            "fields": {
                                "activity_type": "String",
                                "user_short_id": "String",
                            },
                        },
                    ],
                }),
            });

            // promisified gzip
            const gzip = promisify(zlib.gzip);

            // mbtiles tile insert routine
            const insertTile = tileInserter(filedb);

            // process tiles by zoom level (top-down)
            for (let zoom = 0; zoom <= TILES_MAX_ZOOM; zoom += 1) {

                // get list of tile coordinates per zoom level
                // (`many` throws if there are none: coverage found no tiles
                // at this zoom level, which means it is broken)
                const coords = (
                    await db.many<{ x: number; y: number }>(
                        sql(tileMvtEnvelopesGetQuery), { z: zoom },
                    )
                ).map(({ x, y }): MBTileCoords => ({ z: zoom, x, y }));
                info(`number of z:${zoom} tiles: `); shoutnl(coords.length);

                // render tiles (several at a time) and store them
                // (inserts are synchronous, so tasks do not interleave)
                const results = await poolMap(
                    coords,
                    async (tile) => {

                        // postgis tile-rendering request
                        const layers = await db.many<{ layer: Buffer }>(
                            sql(tileMvtGetQuery), tile,
                        );

                        // merge layers
                        const mvt = Buffer.concat(
                            layers.map(({ layer }) => layer),
                        );

                        // coverage promised something here, but nothing
                        // was rendered: the tile is not stored, but reported
                        if (mvt.length === 0) {
                            emptyTiles.push(tile);
                            Counts.bump(stats, "empty (not stored)");
                            return;
                        }

                        // compress and store
                        insertTile({ ...tile, data: await gzip(mvt) });
                        Counts.bump(stats, "baked");

                    },
                    {
                        concurrency: POOL_SIZE,
                        onProgress: (done, total, { x, y }) =>
                            progress(done, total, `x:${x} y:${y}`),
                    },
                );
                infonl();

                failures = failures.concat(
                    collectFailures(coords, results, tileLabel),
                );

            }

            // all tiles (for all zoom levels) processed
            aborted = false;

        } finally {

            filedb.close();

            // a file with failed tiles, or from an aborted run, is partial
            if (aborted || failures.length > 0) {
                await rename(target, partialTarget);
                info("partial mbtiles: "); shoutnl(partialTarget);
            }

        }

        // summary
        emptyTiles.sort((a, b) => a.z - b.z || a.x - b.x || a.y - b.y);
        Counts.print("tiles", stats);
        printSample("empty tiles (not stored)", emptyTiles.map(tileLabel));
        printFailures(failures);
        finishRun(failures.length);

    } catch (e) {
        printError(e);
        process.exit(1);
    }

    return;

};
