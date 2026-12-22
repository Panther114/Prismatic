import type {EqFilter} from "./equalizer";
import {headphonePreset, presetForDevice, type HeadphonePreset} from "./headphonePresets";

export type SoundCharacter = "reference" | "balanced" | "warm" | "clear" | "punch";

export type EnhancerSettings = {
  enabled: boolean;
  /** Play every track at the typical loudness of the library. */
  matchLoudness: boolean;
  /** "auto" follows the playback device; "none" disables; "custom" uses imported filters; otherwise a preset id. */
  headphones: string;
  /** How much of the measured correction is applied, 0–1. */
  correction: number;
  custom: {name: string; filters: EqFilter[]} | null;
  character: SoundCharacter;
  /** Gains (dB) at EQUALIZER_FREQUENCIES. */
  equalizer: number[];
  /** Compensate the ear's weaker bass and treble perception at low volume. */
  adaptToVolume: boolean;
  crossfeed: boolean;
};

export const EQUALIZER_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const EQUALIZER_RANGE_DB = 12;

/**
 * Tonal balance added to the neutral target. "Balanced" keeps the fuller bass
 * most listeners prefer to the laboratory target.
 */
export const CHARACTERS: Array<{id: SoundCharacter; label: string; description: string; filters: EqFilter[]}> = [
  {
    id: "balanced", label: "Balanced", description: "Neutral voices and treble with full low bass.",
    filters: [{type: "lowshelf", freq: 95, gain: 3.5, q: 0.7}, {type: "highshelf", freq: 9000, gain: -1, q: 0.7}],
  },
  {
    id: "warm", label: "Warm", description: "Fuller bass and softer treble for long sessions.",
    filters: [{type: "lowshelf", freq: 140, gain: 5, q: 0.7}, {type: "highshelf", freq: 4500, gain: -2.5, q: 0.7}],
  },
  {
    id: "clear", label: "Clear", description: "More presence and air for voices and acoustic detail.",
    filters: [
      {type: "lowshelf", freq: 95, gain: 2, q: 0.7},
      {type: "peaking", freq: 3200, gain: 1.5, q: 0.8},
      {type: "highshelf", freq: 9000, gain: 1.5, q: 0.7},
    ],
  },
  {
    id: "punch", label: "Punch", description: "Strong low bass and attack for electronic and rock music.",
    filters: [
      {type: "lowshelf", freq: 85, gain: 6, q: 0.7},
      {type: "peaking", freq: 250, gain: -1, q: 0.9},
      {type: "peaking", freq: 4000, gain: 1.5, q: 0.9},
    ],
  },
  {id: "reference", label: "Reference", description: "The measured target without added coloration.", filters: []},
];

export const DEFAULT_ENHANCER: EnhancerSettings = {
  enabled: true,
  matchLoudness: true,
  headphones: "auto",
  correction: 0.75,
  custom: null,
  character: "balanced",
  equalizer: EQUALIZER_FREQUENCIES.map(() => 0),
  adaptToVolume: true,
  crossfeed: false,
};

const clamp = (value: unknown, low: number, high: number, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? Math.min(high, Math.max(low, value)) : fallback;

function parseFilters(value: unknown): EqFilter[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 32).flatMap((item: Partial<EqFilter> | null) => {
    if (!item || (item.type !== "peaking" && item.type !== "lowshelf" && item.type !== "highshelf")) return [];
    const freq = clamp(item.freq, 10, 24_000, NaN);
    const gain = clamp(item.gain, -30, 30, NaN);
    const q = clamp(item.q, 0.05, 30, NaN);
    return [freq, gain, q].every(Number.isFinite) ? [{type: item.type, freq, gain, q}] : [];
  });
}

export function normalizeEnhancer(raw: unknown): EnhancerSettings {
  const value = (raw && typeof raw === "object" ? raw : {}) as Partial<EnhancerSettings>;
  const filters = parseFilters(value.custom?.filters);
  const custom = filters.length ? {name: String(value.custom?.name || "Imported correction").slice(0, 80), filters} : null;
  const known = value.headphones === "none" || (value.headphones === "custom" && custom) || headphonePreset(value.headphones);
  return {
    enabled: value.enabled !== false,
    matchLoudness: value.matchLoudness !== false,
    headphones: known ? String(value.headphones) : DEFAULT_ENHANCER.headphones,
    correction: clamp(value.correction, 0, 1, DEFAULT_ENHANCER.correction),
    custom,
    character: CHARACTERS.some((item) => item.id === value.character)
      ? value.character as SoundCharacter
      : DEFAULT_ENHANCER.character,
    equalizer: EQUALIZER_FREQUENCIES.map((_, index) =>
      clamp(value.equalizer?.[index], -EQUALIZER_RANGE_DB, EQUALIZER_RANGE_DB, 0)),
    adaptToVolume: value.adaptToVolume !== false,
    crossfeed: Boolean(value.crossfeed),
  };
}

/** The headphone preset in effect for the settings and the current playback device. */
export function activeHeadphones(settings: EnhancerSettings, deviceName: string | null): HeadphonePreset | undefined {
  return settings.headphones === "auto" ? presetForDevice(deviceName) : headphonePreset(settings.headphones);
}

export type FilterGroups = {correction: EqFilter[]; character: EqFilter[]; equalizer: EqFilter[]};

/** Every filter the settings call for, in playback order. */
export function filterGroups(settings: EnhancerSettings, deviceName: string | null): FilterGroups {
  const measured = settings.headphones === "custom"
    ? settings.custom?.filters ?? []
    : activeHeadphones(settings, deviceName)?.filters ?? [];
  return {
    correction: settings.correction > 0
      ? measured.map((filter) => ({...filter, gain: filter.gain * settings.correction}))
      : [],
    character: CHARACTERS.find((item) => item.id === settings.character)?.filters ?? [],
    equalizer: settings.equalizer.some(Boolean)
      ? EQUALIZER_FREQUENCIES.map((freq, index) => ({type: "peaking" as const, freq, gain: settings.equalizer[index], q: 1.41}))
      : [],
  };
}

export const allFilters = (groups: FilterGroups) => [...groups.correction, ...groups.character, ...groups.equalizer];
