/**
 * @license BSD-2-Clause
 * @copyright Mat. 2026-present
 */

import { distinctTiles } from "~common/mbtiles/math";
import { mean, median, quantile } from "~common/lib/math";
import { type AltitudeDatum, toEllipsoidalTrack } from "~common/geo/altitude";
import type { GeoidGrid } from "~common/geo/geoid";
import type { Point2D, Point4D } from "~common/geo/type";
import type { TerrainLocation, TerrainSampler } from "~common/geo/terrain";




/**
 * Altitude normalization options (all lengths in metres).
 */
export type IgcAltitudeOptions = {

    // datum assumed when it cannot be assessed
    // (no terrain coverage, inconclusive evidence)
    fallbackDatum: AltitudeDatum;

    // number of points at the beginning/end of a track used as "ground"
    // anchors (median over them)
    anchorPoints: number;

    // minimum number of terrain-covered points in an anchor
    minAnchorSamples: number;

    // below this |geoid undulation| the two datums are indistinguishable
    // (and the conversion is negligible)
    minUndulation: number;

    // ceiling of the total constant altitude shift; a larger shift is not
    // applied at all (something is off: start in the air, DEM void, ...)
    maxShift: number;

    // "terrain floor" rule on top of the start anchor
    advanced: boolean;

    // robust "lowest point" (quantile of height above terrain)
    advancedQuantile: number;

    // how far below the terrain the quantile may be (DEM and canopy error)
    advancedTolerance: number;

    // largest lift the advanced rule may add on top of the basic shift;
    // more disagrees with the start anchor, so the advanced rule is rejected
    advancedMaxLift: number;

    // minimum number of terrain samples needed for the advanced rule
    minAdvancedSamples: number;

    // at most this many track vertices are compared with the terrain
    maxSamples: number;

    // at most this many distinct terrain tiles are downloaded for the
    // advanced rule (the zoom level is lowered until it fits)
    tileBudget: number;

};




/**
 * Sane defaults.
 */
export const DEFAULT_IGC_ALTITUDE_OPTIONS: IgcAltitudeOptions = {
    fallbackDatum: "ellipsoid",
    anchorPoints: 10,
    minAnchorSamples: 3,
    minUndulation: 10,
    maxShift: 100,
    advanced: true,
    advancedQuantile: 0.01,
    advancedTolerance: 15,
    advancedMaxLift: 30,
    minAdvancedSamples: 20,
    maxSamples: 2000,
    tileBudget: 48,
};




/**
 * What happened to a track.
 */
export type IgcAltitudeReport = {

    // terrain data for the start point
    terrain: "covered" | "no-coverage" | "not-assessed";
    terrainSource?: string;
    terrainZoom?: number;

    // datum assessment and the datum actually used for the conversion
    datumVerdict: AltitudeDatum | "indeterminate" | "unassessed";
    datumUsed: AltitudeDatum;
    datumConfidence?: "high" | "medium" | "low";

    // mean geoid undulation (m) at the anchors
    undulation?: number;

    // anchor offset (m) from the terrain under each datum hypothesis
    geoidOffset?: number;
    ellipsoidOffset?: number;

    // constant shift
    shiftStatus: "applied" | "capped" | "no-coverage" | "skipped";
    shiftBasic: number;
    shiftLift: number;
    shiftTotal: number;
    advanced: "applied" | "not-needed" | "rejected" | "skipped";

};




/**
 * Normalized track together with the account of what was done to it.
 */
export type NormalizedIgcTrack = {
    track: Point4D[];
    report: IgcAltitudeReport;
};




// -- datum assessment -------------------------------------------------------




/**
 * "Ground" anchor of a track (start or landing):
 *   offset     -- median of (altitude in file - terrain height), m
 *   undulation -- median geoid undulation N, m
 */
export type AnchorOffset = { offset: number; undulation: number };




/**
 * Assesment of used datum for analyzed track.
 */
export type DatumAssessment = {
    verdict: AltitudeDatum | "indeterminate";
    confidence: "high" | "medium" | "low";
    undulation: number;
    geoidOffset: number;
    ellipsoidOffset: number;
};




/**
 * Decide whether the altitudes in a file are above the geoid or above the
 * ellipsoid, given ground anchors (the track starts and ends on the ground).
 *
 * Under "geoid" the anchor offset is o; under "ellipsoid" it is o - N.
 * The decision boundary is o = N / 2. The further the mean offset is from
 * the boundary (relative to N / 2), the more confident the verdict. Anchors
 * disagreeing with each other by more than N / 2 lower the confidence by
 * one level, and so does a best-case offset beyond `maxShift`. Low
 * confidence (or |N| below `minUndulation`) gives "indeterminate".
 */
export const assessDatum = (
    anchors: readonly AnchorOffset[],
    options: Pick<IgcAltitudeOptions, "minUndulation" | "maxShift">,
): DatumAssessment => {
    const undulation = mean(anchors.map((a) => a.undulation));
    const geoidOffset = mean(anchors.map((a) => a.offset));
    const ellipsoidOffset = geoidOffset - undulation;
    const base = { undulation, geoidOffset, ellipsoidOffset };

    if (Math.abs(undulation) < options.minUndulation) {
        return { verdict: "indeterminate", confidence: "low", ...base };
    }

    const half = Math.abs(undulation) / 2;
    const ratio = Math.abs(geoidOffset - undulation / 2) / half;
    let level = ratio >= 0.5 ? 2 : ratio >= 0.25 ? 1 : 0;

    if (anchors.length > 1) {
        const offsets = anchors.map((a) => a.offset);
        if (Math.max(...offsets) - Math.min(...offsets) > half) level -= 1;
    }
    if (
        Math.min(Math.abs(geoidOffset), Math.abs(ellipsoidOffset)) >
        options.maxShift
    ) level = 0;

    if (level <= 0) {
        return { verdict: "indeterminate", confidence: "low", ...base };
    }

    return {
        verdict: Math.abs(geoidOffset) <= Math.abs(ellipsoidOffset)
            ? "geoid"
            : "ellipsoid",
        confidence: level >= 2 ? "high" : "medium",
        ...base,
    };
};




/**
 * The datum to convert from: the verdict, or `fallbackDatum`
 * if the evidence was inconclusive.
 */
const datumToUse = (
    assessment: DatumAssessment,
    options: Pick<IgcAltitudeOptions, "fallbackDatum">,
): AltitudeDatum =>
    assessment.verdict === "indeterminate"
        ? options.fallbackDatum
        : assessment.verdict;




// -- constant shift planning ------------------------------------------------




/**
 * Constant altitude shift plan.
 */
export type ShiftPlan = {
    status: "applied" | "capped";
    basic: number;
    lift: number;
    total: number;
    advanced: "applied" | "not-needed" | "rejected" | "skipped";
};




/**
 * Plan a constant altitude shift.
 *
 * Both inputs are offsets "track height - terrain height" in the same
 * vertical frame (positive: the track is above the terrain).
 *
 * Basic rule: shift so that the median of the start anchor offsets becomes
 * zero (the track starts on the ground). It is the sanity check of the
 * advanced rule.
 *
 * Advanced rule: after the basic shift, the `advancedQuantile` of all
 * sampled offsets must not be lower than `-advancedTolerance`; if it is,
 * the track is lifted by the missing amount (never lowered). It is
 * rejected when the needed lift exceeds `advancedMaxLift` (the track
 * contradicts its own start anchor, so it is not a constant offset) or
 * pushes the total beyond `maxShift`.
 */
export const planShift = (
    input: {
        startOffsets: readonly number[];
        sampledOffsets?: readonly number[];
    },
    options: Pick<
        IgcAltitudeOptions,
        | "maxShift"
        | "advanced"
        | "advancedQuantile"
        | "advancedTolerance"
        | "advancedMaxLift"
        | "minAdvancedSamples"
    >,
): ShiftPlan => {
    const basic = -median(input.startOffsets);

    if (Math.abs(basic) > options.maxShift) {
        return {
            status: "capped",
            basic,
            lift: 0,
            total: 0,
            advanced: "skipped",
        };
    }

    const sampled = input.sampledOffsets;
    if (
        !options.advanced ||
        !sampled ||
        sampled.length < options.minAdvancedSamples
    ) {
        return {
            status: "applied",
            basic,
            lift: 0,
            total: basic,
            advanced: "skipped",
        };
    }

    const floor = quantile(
        sampled.map((o) => o + basic),
        options.advancedQuantile,
    );
    const needed = Math.max(0, -floor - options.advancedTolerance);

    if (needed === 0) {
        return {
            status: "applied",
            basic,
            lift: 0,
            total: basic,
            advanced: "not-needed",
        };
    }
    if (
        needed > options.advancedMaxLift ||
        Math.abs(basic + needed) > options.maxShift
    ) {
        return {
            status: "applied",
            basic,
            lift: 0,
            total: basic,
            advanced: "rejected",
        };
    }

    return {
        status: "applied",
        basic,
        lift: needed,
        total: basic + needed,
        advanced: "applied",
    };
};




/**
 * Raise or lower every point by `delta` metres (time and position intact).
 */
const shiftAltitude = (
    track: readonly Point4D[],
    delta: number,
): Point4D[] =>
    track.map(([lon, lat, alt, t]): Point4D => [lon, lat, alt + delta, t]);




// -- report assembly --------------------------------------------------------




/**
 * Report fields of a track whose altitude was not shifted.
 */
const NO_SHIFT = {
    shiftStatus: "skipped",
    shiftBasic: 0,
    shiftLift: 0,
    shiftTotal: 0,
    advanced: "skipped",
} as const;




/**
 * Terrain data was missing (or the track too short to ask for it).
 */
const reportWithoutTerrain = (
    options: Pick<IgcAltitudeOptions, "fallbackDatum">,
    status: "no-coverage" | "not-assessed",
): IgcAltitudeReport => ({
    terrain: status,
    datumVerdict: "unassessed",
    datumUsed: options.fallbackDatum,
    ...NO_SHIFT,
    shiftStatus: status === "no-coverage" ? "no-coverage" : "skipped",
});




/**
 * Terrain data was there, datum assessed, shift not decided yet.
 */
const reportWithDatum = (
    location: TerrainLocation,
    assessment: DatumAssessment,
    datumUsed: AltitudeDatum,
): IgcAltitudeReport => ({
    terrain: "covered",
    terrainSource: location.source.name,
    terrainZoom: location.zoom,
    datumVerdict: assessment.verdict,
    datumUsed,
    datumConfidence: assessment.confidence,
    undulation: assessment.undulation,
    geoidOffset: assessment.geoidOffset,
    ellipsoidOffset: assessment.ellipsoidOffset,
    ...NO_SHIFT,
});




/**
 * The shift decision.
 */
const withShiftPlan = (
    report: IgcAltitudeReport,
    plan: ShiftPlan,
): IgcAltitudeReport => ({
    ...report,
    shiftStatus: plan.status,
    shiftBasic: plan.basic,
    shiftLift: plan.lift,
    shiftTotal: plan.total,
    advanced: plan.advanced,
});




// -- comparing a track with the terrain ------------------------------------




/**
 * Everything needed to ask "how high is this point above the ground".
 */
type TerrainContext = {
    terrain: TerrainSampler;
    location: TerrainLocation;
    grid: GeoidGrid;
};




/**
 * Offset of a point's height from the terrain below it,
 * and the geoid undulation there.
 * Points without terrain data are left out.
 */
const compareWithTerrain = async (
    points: readonly Point4D[],
    { terrain, location, grid }: TerrainContext,
    zoom?: number,
): Promise<AnchorOffset[]> => {
    const out: AnchorOffset[] = [];
    for (const [lon, lat, alt] of points) {
        const ground = await terrain.elevation(location, lon, lat, zoom);
        if (ground === undefined) continue;
        out.push({
            offset: alt - ground,
            undulation: grid.undulation(lon, lat),
        });
    }
    return out;
};




/**
 * Offset of a point whose height is above the ellipsoid,
 * from the terrain lifted to the ellipsoid (terrain + N):
 * (height - terrain) - N
 */
const inEllipsoidalFrame = (s: AnchorOffset): number =>
    s.offset - s.undulation;




/**
 * Enough terrain-covered points to trust a measurement (at least one).
 */
const hasEnough = (
    samples: readonly AnchorOffset[],
    needed: number,
): boolean =>
    samples.length > 0 && samples.length >= needed;




/**
 * ...
 */
const toAnchor = (
    samples: readonly AnchorOffset[],
    needed: number,
): AnchorOffset | undefined =>
    hasEnough(samples, needed)
        ? {
            offset: median(samples.map((s) => s.offset)),
            undulation: median(samples.map((s) => s.undulation)),
        }
        : undefined;




/**
 * ...
 */
type AnchorOptions = Pick<
    IgcAltitudeOptions,
    | "anchorPoints"
    | "minAnchorSamples"
>;




/**
 * How many points form an anchor and how many of them need terrain data.
 */
const anchorSize = (
    trackLength: number,
    options: AnchorOptions,
): { count: number; needed: number } => {
    const count = Math.max(1, Math.min(options.anchorPoints, trackLength >> 1));
    return { count, needed: Math.min(options.minAnchorSamples, count) };
};




/**
 * Ground anchors of a track as in the file (datum unknown): the start,
 * and the landing if it has terrain data.
 * `undefined` without a start anchor.
 */
const measureAnchors = async (
    track: readonly Point4D[],
    context: TerrainContext,
    options: AnchorOptions,
): Promise<AnchorOffset[] | undefined> => {
    const { count, needed } = anchorSize(track.length, options);
    const start = toAnchor(
        await compareWithTerrain(track.slice(0, count), context),
        needed,
    );
    if (!start) return undefined;
    const end = toAnchor(
        await compareWithTerrain(track.slice(-count), context),
        needed,
    );
    return end ? [start, end] : [start];
};




/**
 * Offsets of the first points of a track (already on the ellipsoid) from
 * the terrain. `undefined` if there is too little terrain data there.
 */
const measureStartOffsets = async (
    track: readonly Point4D[],
    context: TerrainContext,
    options: AnchorOptions,
): Promise<number[] | undefined> => {
    const { count, needed } = anchorSize(track.length, options);
    const samples = await compareWithTerrain(track.slice(0, count), context);

    return hasEnough(samples, needed)
        ? samples.map(inEllipsoidalFrame)
        : undefined;
};




// -- sampling the whole track (input of the advanced rule) -----------------




/**
 * At most about `max` items evenly spread over `items`; the first and the
 * last one are always kept (so the result may exceed `max` by one).
 */
export const thinEvenly = <T>(items: readonly T[], max: number): T[] => {
    const stride = Math.max(1, Math.ceil(items.length / max));
    return items.filter((_, i) => i % stride === 0 || i === items.length - 1);
};




/**
 * Finest zoom level in [`minZoom`, `startZoom`] at which the points need
 * no more than `budget` distinct tiles; `undefined` if none does.
 */
export const zoomWithinBudget = (
    points: readonly Point2D[],
    startZoom: number,
    minZoom: number,
    budget: number,
): number | undefined => {
    for (let zoom = startZoom; zoom >= minZoom; zoom -= 1) {
        if (distinctTiles(points, zoom).length <= budget) return zoom;
    }
    return undefined;
};




/**
 * Offsets from the terrain of vertices spread over the whole track
 * (already on the ellipsoid). Downloads the needed terrain tiles first.
 * `undefined` if the track needs too many tiles, or the terrain covers
 * less than half of the sampled vertices (no verdict possible).
 */
const sampleTrackOffsets = async (
    track: readonly Point4D[],
    context: TerrainContext,
    options: Pick<IgcAltitudeOptions, "maxSamples" | "tileBudget">,
): Promise<number[] | undefined> => {
    const { terrain, location } = context;
    const sample = thinEvenly(track, options.maxSamples);
    const points = sample.map((p): [number, number] => [p[0], p[1]]);
    const zoom = zoomWithinBudget(
        points, location.zoom, terrain.minZoom, options.tileBudget,
    );

    if (zoom === undefined) return undefined;
    await terrain.prefetch(location, points, zoom);
    const samples = await compareWithTerrain(sample, context, zoom);

    return samples.length >= sample.length / 2
        ? samples.map(inEllipsoidalFrame)
        : undefined;
};




// -- pipeline --------------------------------------------------------------




/**
 * Validation only: points with non-finite or out-of-range values
 * are dropped, altitudes (of an "ellipsoid" track) are not converted.
 */
const sanitizeTrack = (
    track: readonly Point4D[],
    grid: GeoidGrid,
): Point4D[] => toEllipsoidalTrack(track, "ellipsoid", grid);




/**
 * The result when there is no terrain data:
 * conversion with the fallback datum only, no shift.
 */
const conversionOnly = (
    track: readonly Point4D[],
    grid: GeoidGrid,
    options: Pick<IgcAltitudeOptions, "fallbackDatum">,
    status: "no-coverage" | "not-assessed",
): NormalizedIgcTrack => ({
    track: toEllipsoidalTrack(track, options.fallbackDatum, grid),
    report: reportWithoutTerrain(options, status),
});




/**
 * Normalize altitudes of an IGC track to the `track.simple` convention
 * (height above the WGS84 ellipsoid), correcting a constant vertical error.
 *
 *   1. terrain at the start point is located (sources in priority order,
 *      finest zoom available there); without coverage the altitudes are
 *      only converted with `fallbackDatum` and no shift is made
 *   2. the datum of the file is assessed from the start and landing anchors
 *   3. altitudes are converted to the ellipsoid
 *   4. constant shift: the start anchor on the terrain (basic rule), then
 *      the "never below terrain" check (advanced rule), both limited by
 *      `maxShift`
 *
 * Terrain heights are taken as heights above the EGM2008 geoid (the datum
 * of Terrarium tiles); on the ellipsoid the terrain is `height + N`.
 *
 * Throws `TerrainUnavailableError` when the terrain sources could not
 * answer (retry later) - never silently skips a correction in that case.
 */
export const normalizeIgcAltitude = async (
    track: readonly Point4D[],
    deps: { grid: GeoidGrid; terrain: TerrainSampler },
    overrides: Partial<IgcAltitudeOptions> = {},
): Promise<NormalizedIgcTrack> => {
    const options: IgcAltitudeOptions = {
        ...DEFAULT_IGC_ALTITUDE_OPTIONS,
        ...overrides,
    };
    const { grid, terrain } = deps;
    const clean = sanitizeTrack(track, grid);
    const withoutTerrain = (status: "no-coverage" | "not-assessed") =>
        conversionOnly(clean, grid, options, status);

    // 1. terrain at the start point
    if (clean.length < 2) return withoutTerrain("not-assessed");
    const [startLon, startLat] = clean[0] as Point4D;
    const location = await terrain.locate(startLon, startLat);
    if (!location) return withoutTerrain("no-coverage");
    const context: TerrainContext = { terrain, location, grid };

    // 2. datum
    const anchors = await measureAnchors(clean, context, options);
    if (!anchors) return withoutTerrain("no-coverage");
    const assessment = assessDatum(anchors, options);
    const datum = datumToUse(assessment, options);

    // 3. conversion to the ellipsoid
    const converted = toEllipsoidalTrack(clean, datum, grid);
    const report = reportWithDatum(location, assessment, datum);

    // 4. constant shift
    const startOffsets = await measureStartOffsets(converted, context, options);
    if (!startOffsets) return { track: converted, report };
    const sampledOffsets = options.advanced
        ? await sampleTrackOffsets(converted, context, options)
        : undefined;
    const plan = planShift({ startOffsets, sampledOffsets }, options);

    return {
        track: plan.status === "applied"
            ? shiftAltitude(converted, plan.total)
            : converted,
        report: withShiftPlan(report, plan),
    };
};
