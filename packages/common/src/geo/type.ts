/**
 * Otrails - trails, open.
 *
 * @license BSD-2-Clause
 * @copyright Mat. 2026-present
 */



/**
 * Point2D: geo coordinates (lon, lat), tile space or screen space.
 */
export type Point2D = [x: number, y: number];




/**
 * Point3D - geo coordinates (lon, lat, alt) or 3D space.
 */
export type Point3D = [x: number, y: number, z: number];




/**
 * Point4D: 3D + time.
 * - [lon (deg), lat (deg), alt (m), timestamp (epoch ms)]
 * - [x (m), y (m), height above the EGM2008 geoid (m), epoch ms]
 * - EPSG:3857 + EPSG:3855-like vertical datum.
 */
export type Point4D = [x: number, y: number, z: number, t: number];
