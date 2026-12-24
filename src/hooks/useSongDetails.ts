import {useEffect, useRef} from "react";
import {api} from "../api";
import {errorText, plural} from "../lib/errors";
import {loadLyrics} from "../lib/lyricsService";
import {findDetails, needsDetails, RETRY_FOUND_MS, RETRY_NONE_MS, RETRY_SOON_MS} from "../lib/songDetails";
import {toast} from "../lib/toast";
import type {Track} from "../types";
import {useEvent} from "./useEvent";

type Options = {
  tracks: Track[];
  ready: boolean;
  /** Lookups of missing song details are allowed. */
  enabled: boolean;
  /** Lookups of lyrics are allowed. */
  lyrics: boolean;
  onTracks: (tracks: Track[]) => void;
};

/** Apple Music accepts about 20 searches per minute. */
const SEARCH_INTERVAL_MS = 3000;
const PAUSE_MS = 1500;
/** Next attempt after the connection failed. */
const OFFLINE_MS = 5 * 60 * 1000;

/** Timers overflow on large negative delays, so those are cut off. */
const wait = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, Math.max(0, ms)));
const nameKey = (track: Track) => `${track.id}|${track.lookup?.name}`;

/**
 * Completes songs in the background, one at a time: details that the files
 * lack, and the lyrics of songs that were added while the app is open.
 */
export function useSongDetails(options: Options) {
  const latest = useRef(options);
  latest.current = options;
  const running = useRef(false);
  /** Songs of the first library reading; only later ones get lyrics in advance. */
  const present = useRef<Set<string> | null>(null);
  const tried = useRef(new Set<string>());
  const nextSearch = useRef(0);
  const retry = useRef<number | undefined>(undefined);

  const undo = async (ids: string[]) => {
    try {
      latest.current.onTracks((await api.details?.discard(ids)) ?? []);
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  /** Returns the updated song when something about it changed. */
  const complete = async (track: Track): Promise<Track | null> => {
    const details = api.details;
    if (!details || !track.lookup) return null;
    const result = await findDetails(track, async (title, artist) => {
      await wait(nextSearch.current - Date.now());
      nextSearch.current = Date.now() + SEARCH_INTERVAL_MS;
      return details.search(title, artist);
    });
    const delay = !result.complete ? RETRY_SOON_MS : result.matched ? RETRY_FOUND_MS : RETRY_NONE_MS;
    let updated: Track;
    try {
      updated = await details.save(track.id, track.lookup.name, result.found, Date.now() + delay);
    } catch {
      // The song may have been removed meanwhile; the others are not affected.
      return null;
    }
    latest.current.onTracks([updated]);
    // The next step must not work with the old title before the window has rendered.
    latest.current = {...latest.current, tracks: latest.current.tracks.map((item) => (item.id === updated.id ? updated : item))};
    return Object.keys(result.found).length ? updated : null;
  };

  const run = useEvent(async () => {
    if (running.current || !api.details) return;
    running.current = true;
    window.clearTimeout(retry.current);
    const changed: Track[] = [];
    try {
      for (;;) {
        const {tracks, enabled, lyrics} = latest.current;
        const track = enabled ? tracks.find((item) => !tried.current.has(nameKey(item)) && needsDetails(item)) : undefined;
        if (track) {
          const updated = await complete(track);
          tried.current.add(nameKey(track));
          if (updated) changed.push(updated);
          continue;
        }
        const added = lyrics ? tracks.find((item) => !item.external && !present.current?.has(item.id)) : undefined;
        if (!added) break;
        present.current?.add(added.id);
        await loadLyrics(added, true).catch(() => undefined);
        await wait(PAUSE_MS);
      }
    } catch {
      // Usually no connection; the remaining songs are tried again later.
      retry.current = window.setTimeout(() => void run(), OFFLINE_MS);
    } finally {
      running.current = false;
    }
    if (!changed.length) return;
    const [first] = changed;
    toast.info(changed.length === 1
      ? `Song details completed: “${first.title}” by ${first.artist}.`
      : `Details of ${plural(changed.length, "song")} completed.`, {
      durationMs: 12_000,
      actionLabel: "Undo",
      onAction: () => void undo(changed.map((track) => track.id)),
    });
  });

  const {tracks, ready, enabled, lyrics} = options;
  useEffect(() => {
    if (!ready) return;
    present.current ??= new Set(tracks.map((track) => track.id));
    // Leaves the first moments to the player.
    const timer = window.setTimeout(() => void run(), 800);
    return () => window.clearTimeout(timer);
  }, [tracks, ready, enabled, lyrics, run]);

  useEffect(() => {
    const again = () => void run();
    window.addEventListener("online", again);
    return () => {
      window.removeEventListener("online", again);
      window.clearTimeout(retry.current);
    };
  }, [run]);
}
