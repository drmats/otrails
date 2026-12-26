/**
 * Otrails - trails, open.
 *
 * @license BSD-2-Clause
 * @copyright Mat. 2026-present
 */

import { isString } from "@xcmats/js-toolbox/type";

import type { CliAction } from "~common/framework/actions";
import { useMemory } from "~cli/setup/memory";
import { info, infonl, oknl, progress, shoutnl } from "~common/lib/terminal";
import { printError } from "~common/lib/error";
import { poolMap } from "~common/lib/async";
import { Counts } from "~common/lib/dev";
import {
    collectFailures,
    finishRun,
    printFailures,
} from "~common/lib/report";
import type { Point4D } from "~common/geo/type";
import { loadGeoidGrid } from "~common/geo/geoid";
import { toLinestringZm } from "~common/geo/tools";
import { deriveMercatorLine } from "~common/geo/mercator";
import { TILES_MAX_ZOOM } from "~common/app/config";

import tileLodFunctionsDdlQuery from "~common/app/queries/tileLodFunctions.ddl.sql";
import tileTrackLineDdlQuery from "~common/app/queries/tileTrackLine.ddl.sql";
import tileTrackLineIdsGetQuery from "~common/app/queries/tileTrackLineIds.get.sql";
import tileTrackLineUpsertQuery from "~common/app/queries/tileTrackLine.upsert.sql";
import tileTrackLodDdlQuery from "~common/app/queries/tileTrackLod.ddl.sql";
import tileTrackLodRebuildQuery from "~common/app/queries/tileTrackLod.rebuild.sql";
import trackSimpleCoordsGetQuery from "~common/app/queries/trackSimpleCoords.get.sql";




// bump whenever the derivation changes (geoid model, projection, the
// levels of detail - tolerances in tile.lod_line, chunk size, ...):
// tracks derived by an older version are re-derived on the next run
const PIPELINE_VERSION = 1;




// promise pool size (must not exceed the database connection pool size)
const POOL_SIZE = 8;




// parallel arrays returned by trackSimpleCoords.get.sql
type TrackCoords = {
    lon: number[] | null;
    lat: number[] | null;
    alt: number[] | null;
    t: number[] | null;
};




/**
 * Process geometry from `track.simple` table
 * and derive appropriate data for `tile.track_line` table.
 */
export const deriveTileLines: CliAction = async () => {

    const { db, sql, vars } = useMemory();

    // extract process configuration variables
    const { geoidGridPath } = vars;

    try {

        // check variables validity
        if (!isString(geoidGridPath)) {
            throw new Error("Missing or malformed [geoidGridPath] variable.");
        }

        // ensure the presence of the tile data tables and functions
        // (the order matters: levels of detail refer to track lines)
        for (const ddl of [
            tileTrackLineDdlQuery,
            tileLodFunctionsDdlQuery,
            tileTrackLodDdlQuery,
        ]) {
            await db.none(sql(ddl));
        }

        // geoid grid (EGM2008)
        info("loading geoid grid... ");
        const grid = await loadGeoidGrid(geoidGridPath);
        oknl("OK");

        // tracks to process (new ones and the ones from older pipelines)
        const ids = await db.any<{ id: number }>(
            sql(tileTrackLineIdsGetQuery), { version: PIPELINE_VERSION },
        );
        info("number of tracks to derive: "); shoutnl(ids.length);

        // derivation outcomes
        const stats: Counts = {};

        // derive (and store) the tile line of a single track, together
        // with its levels of detail
        const deriveTrack = async ({ id }: { id: number }): Promise<void> => {

            // vertices: [lon, lat, h above the ellipsoid, epoch ms]
            const c = await db.one<TrackCoords>(
                sql(trackSimpleCoordsGetQuery), { id },
            );
            const lon = c.lon ?? [];
            const lat = c.lat ?? [];
            const alt = c.alt ?? [];
            const t = c.t ?? [];
            const track = lon.map(
                (x, i): Point4D => [x, lat[i], alt[i], t[i]],
            );

            // projection + conversion to height above the geoid
            const derived = deriveMercatorLine(track, grid);
            if (!derived.ok) {
                Counts.bump(stats, `skipped (${derived.reason})`);
                return;
            }

            // store the line and rebuild its levels of detail (the
            // simplified line of every zoom level, cut into chunks) in one
            // transaction: they never disagree with each other, and a track
            // is "done" (its version is current) only when all of it is
            await db.tx(async (t) => {
                await t.none(sql(tileTrackLineUpsertQuery), {
                    id,
                    version: PIPELINE_VERSION,
                    wkt: toLinestringZm(derived.points),
                });
                await t.none(sql(tileTrackLodRebuildQuery), {
                    id,
                    maxZoom: TILES_MAX_ZOOM,
                });
            });
            Counts.bump(stats, "derived");

        };

        // derive tile lines (several tracks at a time)
        const results = await poolMap(ids, deriveTrack, {
            concurrency: POOL_SIZE,
            onProgress: (done, total) => progress(done, total),
        });
        infonl();

        // summary
        const failures = collectFailures(
            ids, results, ({ id }) => `track:${id}`,
        );
        Counts.print("tracks", stats);
        printFailures(failures);
        finishRun(failures.length);

    } catch (e) {
        printError(e);
        process.exit(1);
    }

    return;

};
