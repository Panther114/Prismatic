import {useCallback, useEffect, useRef, useState} from "react";
import {loadPlayerPrefs, loadPlayerPrefsLocal, savePlayerPrefs} from "../lib/playerPrefs";
import type {PlayerPrefs} from "../types";

const SAVE_DELAY_MS = 400;

/** Settings of the listener. Quick changes, such as a dragged slider, are saved once. */
export function usePrefs() {
  const [prefs, setPrefs] = useState<PlayerPrefs>(loadPlayerPrefsLocal);
  const mode = useRef<"local" | "cloud" | null>(null);
  const latest = useRef(prefs);
  const timer = useRef<number | undefined>(undefined);

  const flush = useCallback(() => {
    if (timer.current === undefined) return;
    window.clearTimeout(timer.current);
    timer.current = undefined;
    if (mode.current) void savePlayerPrefs(mode.current, latest.current);
  }, []);

  const patch = useCallback((change: Partial<PlayerPrefs>) => {
    latest.current = {...latest.current, ...change};
    setPrefs(latest.current);
    // Until the stored settings are loaded, nothing may overwrite them.
    if (!mode.current) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, SAVE_DELAY_MS);
  }, [flush]);

  const load = useCallback(async (from: "local" | "cloud") => {
    const loaded = await loadPlayerPrefs(from);
    mode.current = from;
    latest.current = loaded;
    setPrefs(loaded);
    return loaded;
  }, []);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flush();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("beforeunload", flush);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("beforeunload", flush);
    };
  }, [flush]);

  return {prefs, patch, load};
}
