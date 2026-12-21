/**
 * Otrails - trails, open.
 *
 * @license BSD-2-Clause
 * @copyright Mat. 2026-present
 */

import {
    type PromisePoolResult,
    map,
    promisePool,
} from "@xcmats/js-toolbox/async";
import { isString } from "@xcmats/js-toolbox/type";

import type { CliAction } from "~common/framework/actions";
import { useMemory } from "~cli/setup/memory";
import {
    createAutoSpinner,
    info,
    infonl,
    oknl,
    progress,
    shoutnl,
} from "~common/lib/terminal";
import { printError } from "~common/lib/error";
import type { Point4D } from "~common/geo/type";
import { loadGeoidGrid } from "~common/geo/geoid";
import { toLinestringZm } from "~common/geo/tools";
import { deriveMercatorLine } from "~common/geo/mercator";

import tileTrackLineDdlQuery from "~common/app/queries/tileTrackLine.ddl.sql";
import tileTrackLineIdsGetQuery from "~common/app/queries/tileTrackLineIds.get.sql";
import trackSimpleCoordsGetQuery from "~common/app/queries/trackSimpleCoords.get.sql";
import tileTrackLineUpsertQuery from "~common/app/queries/tileTrackLine.upsert.sql";




// bump whenever the derivation changes (geoid model, projection, ...):
// tracks derived by an older version are re-derived on the next run
const PIPELINE_VERSION = 1;

// promise pool size (must not exceed the database connection pool size)
const DEFAULT_POOL_SIZE = 8;

// how many distinct failures to print in the summary
const MAX_PRINTED_FAILURES = 5;




// parallel arrays returned by trackCoords.get.sql
type TrackCoords = {
    lon: number[] | null;
    lat: number[] | null;
    alt: number[] | null;
    t: number[] | null;
};




// per-track outcome (tasks never reject - failures are values)
type Outcome =
    | { id: number; status: "derived" }
    | { id: number; status: "skipped"; reason: string }
    | { id: number; status: "failed"; error: unknown };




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

        // ensure the presence of tile.track_line data table
        await db.none(sql(tileTrackLineDdlQuery));

        // geoid grid (EGM2008)
        info("loading geoid grid... ");
        const grid = await loadGeoidGrid(geoidGridPath);
        oknl("OK");

        // tracks to process (new ones and the ones from older pipelines)
        const ids = await db.any<{ id: number }>(
            sql(tileTrackLineIdsGetQuery), { version: PIPELINE_VERSION },
        );
        info("number of tracks to derive: "); shoutnl(ids.length);

        // summary
        const stats = {
            derived: 0,
            skipped: {} as Record<string, number>,
            failed: 0,
        };
        const failures: unknown[] = [];

        // outcome handler
        const handleOutcome = async (
            result: PromisePoolResult<Outcome, unknown> | undefined,
        ): Promise<void> => {

            // tasks never reject, but stay defensive
            if (!result || result.status !== "fulfilled") return;

            const outcome = result.value;
            switch (outcome.status) {
                case "derived":
                    stats.derived += 1;
                    break;
                case "skipped":
                    stats.skipped[outcome.reason] =
                        (stats.skipped[outcome.reason] ?? 0) + 1;
                    break;
                case "failed":
                    stats.failed += 1;
                    if (failures.length < MAX_PRINTED_FAILURES) {
                        failures.push(outcome.error);
                    }
                    break;
            }

        };

        // execution pool
        const pool = promisePool<Outcome, unknown>(DEFAULT_POOL_SIZE);

        // schedule derivation of a tile line for each track
        await map(ids) (async ({ id }, i) => {

            // progress-bar
            progress(i + 1, ids.length);

            const result = await pool.exec(async (): Promise<Outcome> => {
                try {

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
                        return { id, status: "skipped", reason: derived.reason };
                    }

                    // store
                    await db.none(sql(tileTrackLineUpsertQuery), {
                        id,
                        version: PIPELINE_VERSION,
                        wkt: toLinestringZm(derived.points),
                    });

                    return { id, status: "derived" };

                } catch (error) {
                    return { id, status: "failed", error };
                }
            });

            // process result
            await handleOutcome(result);

        });

        // await for all tracks still "in flight"
        infonl(); info("closing pool... "); const spinner = createAutoSpinner();
        await map(await pool.finish()) (handleOutcome);
        spinner.dispose(); infonl();

        // summary
        info("derived: "); shoutnl(stats.derived);
        for (const [reason, count] of Object.entries(stats.skipped)) {
            info(`skipped (${reason}): `); shoutnl(count);
        }
        info("failed: "); shoutnl(stats.failed);
        failures.forEach(printError);

        if (stats.failed > 0) {
            process.exitCode = 1;
        } else {
            oknl("DONE");
        }

    } catch (e) {
        printError(e);
        process.exit(1);
    }

    return;

};
