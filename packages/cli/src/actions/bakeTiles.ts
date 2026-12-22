/**
 * Otrails - trails, open.
 *
 * @license BSD-2-Clause
 * @copyright Mat. 2024-present
 */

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
} from "~common/lib/report";
import { setPragmas } from "~common/sqlite/lib";
import type { MBTileCoords } from "~common/mbtiles/type";
import { ensureSchema, metaInserter, tileInserter } from "~common/mbtiles/lib";
import { isoNow } from "~common/lib/time";

import tileMvtEnvelopesGetQuery from "~common/app/queries/tileMvtEnvelopes.get.sql";
import tileMvtGetQuery from "~common/app/queries/tileMvt.get.sql";




// max tile zoom level
const MAX_ZOOM = 14;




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

        // mbtiles destination database
        const filedb = new BetterSqlite3(target);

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
            insertMeta({ name: "maxzoom", value: String(MAX_ZOOM) });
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
                            "maxzoom": MAX_ZOOM,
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
                            "maxzoom": MAX_ZOOM,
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
                            "maxzoom": MAX_ZOOM,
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

            // baking outcomes and failures (all zoom levels together)
            const stats: Counts = {};
            let failures: Failure[] = [];

            // process tiles by zoom level (top-down)
            for (let zoom = 0; zoom <= MAX_ZOOM; zoom += 1) {

                // get list of tile coordinates per zoom level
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
                    async ({ z, x, y }) => {

                        // postgis tile-rendering request
                        const layers = await db.many<{ layer: Buffer }>(
                            sql(tileMvtGetQuery), { z, x, y },
                        );

                        // merge layers, compress and store
                        const mvt = Buffer.concat(
                            layers.map(({ layer }) => layer),
                        );
                        insertTile({ z, x, y, data: await gzip(mvt) });

                        Counts.bump(
                            stats, mvt.length > 0 ? "baked" : "baked (empty)",
                        );

                    },
                    {
                        concurrency: POOL_SIZE,
                        onProgress: (done, total, { x, y }) =>
                            progress(done, total, `x:${x} y:${y}`),
                    },
                );
                infonl();

                failures = failures.concat(collectFailures(
                    coords, results, ({ z, x, y }) => `z:${z} x:${x} y:${y}`,
                ));

            }

            // summary (all tiles, for all zoom levels, processed)
            Counts.print("tiles", stats);
            printFailures(failures);
            finishRun(failures.length);

        } finally {
            filedb.close();
        }

    } catch (e) {
        printError(e);
        process.exit(1);
    }

    return;

};
