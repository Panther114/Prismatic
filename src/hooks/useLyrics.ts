import {useEffect, useMemo, useState} from "react";
import {api} from "../api";
import {errorText} from "../lib/errors";
import type {LyricsRecord} from "../lib/lyrics";
import {loadLyrics} from "../lib/lyricsService";
import {toast} from "../lib/toast";
import type {Track} from "../types";
import {useEvent} from "./useEvent";

export type LyricsState = {
  status: "loading" | "found" | "none" | "failed" | "off";
  record: LyricsRecord | null;
};

type Options = {
  track?: Track;
  /** The song that follows, looked up in advance. */
  next?: Track;
  playing: boolean;
  /** Lookups on the internet are allowed. */
  online: boolean;
};

const LOADING: LyricsState = {status: "loading", record: null};

/** Lyrics of the current song. The result belongs to a song id, so a late answer never shows with another song. */
export function useLyrics({track, next, playing, online}: Options) {
  const [result, setResult] = useState<{id: string; state: LyricsState} | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!track) return;
    let current = true;
    const show = (state: LyricsState) => {
      if (current) setResult({id: track.id, state});
    };
    show(LOADING);
    // Skipping through songs should not send a request for each of them.
    const timer = window.setTimeout(() => {
      loadLyrics(track, online).then(
        (record) => show({status: record?.status ?? "off", record}),
        () => show({status: "failed", record: null}),
      );
    }, 250);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
    // Other changes of the song, such as a new cover, do not concern its lyrics.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [track?.id, track?.title, track?.artist, online, attempt]);

  // Connection problems are usually short.
  const failed = result?.state.status === "failed";
  useEffect(() => {
    if (!failed) return;
    const retry = () => setAttempt((value) => value + 1);
    window.addEventListener("online", retry);
    return () => window.removeEventListener("online", retry);
  }, [failed]);

  useEffect(() => {
    if (!playing || !online || !next || next.id === track?.id) return;
    const timer = window.setTimeout(() => void loadLyrics(next, true).catch(() => undefined), 5000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [next?.id, track?.id, playing, online]);

  /** Store a choice of the listener; null returns to the automatic lookup. */
  const save = useEvent(async (record: LyricsRecord | null) => {
    if (!track) return;
    const {id, external} = track;
    if (record) setResult({id, state: {status: record.status, record}});
    if (external) return;
    try {
      await api.lyrics.save(id, record);
    } catch (cause) {
      toast.error(errorText(cause));
    }
    if (!record) setAttempt((value) => value + 1);
  });

  const state = result && result.id === track?.id ? result.state : LOADING;
  return useMemo(() => ({
    ...state,
    save,
    retry: () => setAttempt((value) => value + 1),
  }), [state, save]);
}

export type LyricsApi = ReturnType<typeof useLyrics>;
