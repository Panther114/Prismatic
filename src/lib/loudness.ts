import type {EqFilter} from "./equalizer";
import type {Track, TrackQuality} from "../types";

export const dbToGain = (db: number) => 10 ** (db / 20);

/** Highest true peak the limiter lets through (dBTP). */
export const CEILING_DB = -1;
/** How far a raised track may push its peaks into the limiter. */
const MAX_PEAK_REDUCTION_DB = 3;
const MAX_BOOST_DB = 12;
/** Used until enough tracks are measured; typical for current releases. */
export const DEFAULT_REFERENCE_LUFS = -10;

/** Typical loudness of the library: the median, kept in a sensible range. */
export function referenceLoudness(tracks: readonly Track[]): number {
  const values = tracks.flatMap((track) => (track.quality ? [track.quality.loudness] : [])).sort((a, b) => a - b);
  if (values.length < 5) return DEFAULT_REFERENCE_LUFS;
  const middle = values.length >> 1;
  const median = values.length % 2 ? values[middle] : (values[middle - 1] + values[middle]) / 2;
  return Math.min(-8, Math.max(-16, median));
}

/**
 * Constant gain (dB) that brings a track to the reference. Quiet, dynamic
 * recordings are raised only as far as the limiter stays inaudible.
 */
export function matchingGain(quality: Pick<TrackQuality, "loudness" | "peakDb"> | null | undefined, reference: number): number {
  if (!quality) return 0;
  const wanted = reference - quality.loudness;
  if (wanted <= 0) return Math.max(-24, wanted);
  return Math.min(wanted, MAX_BOOST_DB, Math.max(0, CEILING_DB - quality.peakDb + MAX_PEAK_REDUCTION_DB));
}

/** Slider position (0–1) to amplitude. A cubic curve makes equal steps sound equal. */
export const volumeToGain = (position: number) => Math.min(1, Math.max(0, position)) ** 3;
export const gainToVolume = (gain: number) => Math.cbrt(Math.min(1, Math.max(0, gain)));

/**
 * Shelf gains (dB) that offset the ear's reduced sensitivity to bass and
 * treble at low level, after the equal-loudness contours of ISO 226. Nothing
 * is added within 6 dB of full volume.
 */
export function volumeCompensation(gain: number): {bass: number; treble: number} {
  if (gain <= 0) return {bass: 0, treble: 0};
  const attenuation = Math.max(0, -20 * Math.log10(gain) - 6);
  return {bass: Math.min(9, attenuation * 0.3), treble: Math.min(2.5, attenuation * 0.08)};
}

/** The compensation as filters for a volume slider position. */
export function volumeShelves(position: number): EqFilter[] {
  const {bass, treble} = volumeCompensation(volumeToGain(position));
  return [
    {type: "lowshelf", freq: 110, gain: bass, q: 1},
    {type: "highshelf", freq: 8000, gain: treble, q: 1},
  ];
}
