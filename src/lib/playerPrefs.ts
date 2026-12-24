import type {LibrarySort, LyricsPrefs, PlayerPrefs, RepeatMode} from "../types";
import {api} from "../api";
import {DEFAULT_ENHANCER, normalizeEnhancer} from "./enhancerSettings";
import {gainToVolume} from "./loudness";

const KEY = "prismatic.playerPrefs";

export const MIN_RATE = 0.5;
export const MAX_RATE = 2;

/** Clamp to the supported range and snap to 0.05 steps so UI labels stay tidy. */
export function normalizeRate(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 1;
  return Math.round(Math.min(MAX_RATE, Math.max(MIN_RATE, value)) * 20) / 20;
}

export const DEFAULT_LYRICS: LyricsPrefs = {auto: true, shown: true, translation: true, romanized: false};

function normalizeLyrics(raw: Partial<LyricsPrefs> | undefined): LyricsPrefs {
  const flag = (key: keyof LyricsPrefs) => (typeof raw?.[key] === "boolean" ? raw[key] : DEFAULT_LYRICS[key]);
  return {auto: flag("auto"), shown: flag("shown"), translation: flag("translation"), romanized: flag("romanized")};
}

const defaults: PlayerPrefs = {
  schemaVersion: 4,
  shuffle: false,
  repeat: "off",
  volume: 0.86,
  muted: false,
  playbackRate: 1,
  visualizerQuality: "high",
  resumeBehavior: "position",
  libraryMode: "songs",
  librarySort: "title",
  compactPlayer: false,
  librarySortDirection: "asc",
  enhancer: DEFAULT_ENHANCER,
  lyrics: DEFAULT_LYRICS,
  autoDetails: true,
};

function parseRepeat(value: unknown): RepeatMode {
  if (value === "all" || value === "one" || value === "off") return value;
  return "off";
}

function parseSort(value: unknown): LibrarySort {
  // "bitrate" was the pre-2.3 name of the quality column.
  if (value === "bitrate") return "quality";
  if (value === "artist" || value === "album" || value === "quality" || value === "duration") return value;
  return "title";
}

export function normalize(raw: Partial<PlayerPrefs> | null | undefined): PlayerPrefs {
  const version = raw?.schemaVersion ?? 0;
  const stored = typeof raw?.volume === "number" && Number.isFinite(raw.volume)
    ? Math.min(1, Math.max(0, raw.volume))
    : null;
  // Before schema 4 the slider was linear: keep the same loudness, not the same position.
  const volume = stored === null ? defaults.volume : version < 4 ? gainToVolume(stored) : stored;
  // Before schema 3 resumeBehavior had no UI and always held the "track"
  // default, so it carries no user choice: adopt the new default.
  const legacy = version < 3;
  return {
    schemaVersion: 4,
    shuffle: Boolean(raw?.shuffle),
    repeat: parseRepeat(raw?.repeat),
    volume,
    muted: Boolean(raw?.muted),
    playbackRate: normalizeRate(raw?.playbackRate),
    // The "low" setting had no control before schema 4.
    visualizerQuality: version >= 4 && raw?.visualizerQuality === "low" ? "low" : "high",
    resumeBehavior: legacy ? "position" : raw?.resumeBehavior === "track" ? "track" : "position",
    libraryMode: raw?.libraryMode === "albums" || raw?.libraryMode === "artists" ? raw.libraryMode : "songs",
    librarySort: parseSort(raw?.librarySort),
    compactPlayer: Boolean(raw?.compactPlayer),
    librarySortDirection: raw?.librarySortDirection === "desc" ? "desc" : "asc",
    enhancer: normalizeEnhancer(raw?.enhancer),
    lyrics: normalizeLyrics(raw?.lyrics),
    autoDetails: raw?.autoDetails !== false,
  };
}

/** Browser-only fallback (Railway). Origin-scoped — not shared with desktop. */
export function loadPlayerPrefsLocal(): PlayerPrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {...defaults};
    return normalize(JSON.parse(raw) as Partial<PlayerPrefs>);
  } catch {
    return {...defaults};
  }
}

function savePlayerPrefsLocal(prefs: PlayerPrefs) {
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Quota / private mode
  }
}

/**
 * Offline local/desktop: prefs on disk under Music/Prismatic/.prismatic/player.json
 * so local web + Electron share the same offline user data.
 */
export async function loadPlayerPrefs(mode: "local" | "cloud"): Promise<PlayerPrefs> {
  if (mode === "local") {
    try {
      return normalize(await api.playerPrefs());
    } catch {
      // fall through
    }
  }
  return loadPlayerPrefsLocal();
}

export async function savePlayerPrefs(mode: "local" | "cloud", prefs: PlayerPrefs): Promise<void> {
  if (mode === "local") {
    try {
      await api.savePlayerPrefs(prefs);
      savePlayerPrefsLocal(prefs);
      return;
    } catch {
      // fall through
    }
  }
  savePlayerPrefsLocal(prefs);
}
