import {listen} from "@tauri-apps/api/event";
import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import {api, isTauri, removalDestination, type ImportResult} from "../api";
import {clientLibrary} from "../lib/clientLibrary";
import {errorText, plural} from "../lib/errors";
import {applyFavorites, favoriteIdSet, FAVORITES_NAME, findFavorites} from "../lib/favorites";
import {playlistStore} from "../lib/playlists";
import {toast} from "../lib/toast";
import type {PlayerPrefs, Playlist, Track, TrackEdit, TrackQuality, WatchFolder} from "../types";
import {useEvent} from "./useEvent";

const POLL_MS = 2500;

type Options = {loadPrefs: (mode: "local" | "cloud") => Promise<PlayerPrefs>};

const fail = (cause: unknown) => {
  toast.error(errorText(cause));
};

/** Songs, playlists and watched folders, with every operation that changes them. */
export function useLibrary({loadPrefs}: Options) {
  const [tracks, setTracks] = useState<Track[]>([]);
  const [playlists, setPlaylists] = useState<Playlist[]>([]);
  const [watchFolders, setWatchFolders] = useState<WatchFolder[]>([]);
  const [musicDirectory, setMusicDirectory] = useState("");
  const [cloudMode, setCloudMode] = useState(false);
  /** False until songs, playlists and settings were read for the first time. */
  const [ready, setReady] = useState(false);
  const [importing, setImporting] = useState(false);
  const [watchBusy, setWatchBusy] = useState(false);
  const cloud = useRef(false);
  const generation = useRef(-1);

  /** Replace the library; songs opened from outside stay until the app closes. */
  const showTracks = useCallback((next: Track[]) => {
    const all = cloud.current ? [...new Map([...next, ...clientLibrary.list()].map((t) => [t.id, t])).values()] : next;
    setTracks((current) => {
      const known = new Set(all.map((track) => track.id));
      return [...all, ...current.filter((track) => track.external && !known.has(track.id))];
    });
    return all;
  }, []);

  const mergeTracks = useCallback((updated: Track[]) => {
    const byId = new Map(updated.map((track) => [track.id, track]));
    setTracks((items) => {
      const known = new Set(items.map((item) => item.id));
      return [
        ...items.map((item) => {
          const next = byId.get(item.id);
          return next ? {...next, quality: next.quality ?? item.quality} : item;
        }),
        ...updated.filter((track) => !known.has(track.id)),
      ];
    });
  }, []);

  const refresh = useCallback(async () => {
    const health = isTauri ? null : await api.health().catch(() => null);
    // The desktop app and the local server own a library on disk. Only a cloud
    // host, or a page without any server, keeps songs in the browser.
    const modeCloud = !isTauri && (!health || (health.mode === "cloud" && !health.desktop));
    cloud.current = modeCloud;
    setCloudMode(modeCloud);
    const mode = modeCloud ? "cloud" : "local";
    playlistStore.setMode(mode);
    if (modeCloud) await clientLibrary.hydrate().catch(fail);

    const [prefs, list, lists, meta] = await Promise.all([
      loadPrefs(mode),
      modeCloud ? [] : api.tracks(),
      playlistStore.load().catch((cause) => {
        fail(cause);
        return null;
      }),
      modeCloud ? null : api.libraryMeta().catch(() => null),
    ]);
    const all = showTracks(list);
    if (lists) setPlaylists(lists);
    if (meta) {
      generation.current = meta.generation;
      setWatchFolders(meta.watchFolders);
      setMusicDirectory(meta.musicDirectory || meta.offlineRoot || "");
      for (const notice of meta.notices ?? []) toast.error(notice, {durationMs: 20_000});
    }
    setReady(true);
    return {prefs, tracks: all};
  }, [loadPrefs, showTracks]);

  // A watched folder changed: the generation counter tells without reading the songs.
  useEffect(() => {
    if (cloudMode || !ready) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "hidden") return;
      void api.libraryMeta().then(async (meta) => {
        for (const notice of meta.notices ?? []) toast.error(notice, {durationMs: 20_000});
        if (meta.generation === generation.current) return;
        generation.current = meta.generation;
        setWatchFolders(meta.watchFolders);
        showTracks(await api.tracks());
      }).catch(() => undefined);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [cloudMode, ready, showTracks]);

  // Measurements arrive in bursts after an import; the list is updated a few times a second at most.
  useEffect(() => {
    if (!isTauri) return;
    const results = new Map<string, TrackQuality | null>();
    let timer: number | undefined;
    const apply = () => {
      timer = undefined;
      const batch = new Map(results);
      results.clear();
      setTracks((items) => items.map((item) => {
        if (!batch.has(item.id)) return item;
        const quality = batch.get(item.id) ?? null;
        return {...item, quality, unmeasurable: !quality};
      }));
    };
    const stop = listen<{id: string; quality: TrackQuality | null}>("track-analysis", ({payload}) => {
      results.set(payload.id, payload.quality);
      timer ??= window.setTimeout(apply, 250);
    });
    return () => {
      window.clearTimeout(timer);
      void stop.then((off) => off());
    };
  }, []);

  const setQuality = useCallback((id: string, quality: TrackQuality) => {
    setTracks((items) => items.map((item) => (item.id === id ? {...item, quality} : item)));
  }, []);

  /** Run an import, show the result, and report it in one message. */
  const runImport = useEvent(async (action: () => Promise<ImportResult | null>): Promise<ImportResult | null> => {
    setImporting(true);
    try {
      const result = await action();
      if (!result) return null;
      showTracks(result.tracks);
      const {added, duplicates, failed} = result;
      if (added) {
        toast.info(`Added ${plural(added, "song")}${duplicates ? `; ${duplicates} already in the library` : ""}.`);
      } else if (duplicates) {
        toast.info(duplicates === 1 ? "The song is already in the library." : `All ${duplicates} songs are already in the library.`);
      } else if (!failed.length) {
        toast.info("No supported audio files were found.");
      }
      if (failed.length) {
        toast.error(`${plural(failed.length, "file")} could not be imported: ${failed.slice(0, 3).join("; ")}${failed.length > 3 ? "; …" : ""}`);
      }
      return result;
    } catch (cause) {
      fail(cause);
      return null;
    } finally {
      setImporting(false);
    }
  });

  const importFiles = useCallback(
    (files?: File[]) => runImport(() => (cloud.current ? clientLibrary.importFiles(files ?? []) : api.importAudio(files))),
    [runImport],
  );
  const importPaths = useCallback(
    (paths: string[], depth?: number) => runImport(async () => (await api.importPaths?.(paths, depth)) ?? null),
    [runImport],
  );
  const importFolder = useCallback(
    (path: string, depth: number) => runImport(() => api.importFolder(path, depth)),
    [runImport],
  );
  const browseFolder = useCallback(async () => {
    try {
      return (await api.browseWatchFolder()).path;
    } catch (cause) {
      fail(cause);
      return null;
    }
  }, []);

  const openExternal = useEvent(async (paths: string[]): Promise<Track[]> => {
    try {
      const opened = (await api.openExternal?.(paths)) ?? [];
      mergeTracks(opened);
      if (!opened.length) toast.info("No supported audio files were found.");
      return opened;
    } catch (cause) {
      fail(cause);
      return [];
    }
  });

  /** Change title, artist or album; rejects when nothing could be saved. */
  const updateTracks = useEvent(async (ids: string[], edit: TrackEdit, writeFiles: boolean) => {
    const clientOnly = new Set(tracks.filter((track) => track.clientOnly).map((track) => track.id));
    const local = ids.filter((id) => clientOnly.has(id));
    const stored = ids.filter((id) => !clientOnly.has(id));
    mergeTracks(local.flatMap((id) => clientLibrary.update(id, edit) ?? []));
    if (!stored.length) return;
    const result = await api.updateTracks(stored, edit, writeFiles);
    mergeTracks(result.tracks);
    if (result.failed.length) {
      toast.error(`The tags of ${plural(result.failed.length, "file")} could not be written: ${result.failed.slice(0, 3).join("; ")}`);
    }
  });

  const removeTracks = useEvent(async (ids: string[]) => {
    const wanted = new Set(ids);
    const targets = tracks.filter((track) => wanted.has(track.id));
    const external = targets.filter((track) => track.external);
    const inBrowser = targets.filter((track) => track.clientOnly);
    const stored = targets.filter((track) => !track.external && !track.clientOnly);
    try {
      const gone = [...external, ...inBrowser].map((track) => track.id);
      for (const track of inBrowser) clientLibrary.remove(track.id);
      // Positions in playlists, so that an undo restores them as well.
      const memberships = playlistStore.list().flatMap((playlist) => {
        const places = playlist.trackIds.flatMap((id, index) => (wanted.has(id) ? [{id, index}] : []));
        return places.length ? [{id: playlist.id, places}] : [];
      });
      if (stored.length) {
        const result = await api.removeTracks(stored.map((track) => track.id));
        gone.push(...result.removed);
        showTracks(result.tracks);
        if (result.failed.length) {
          toast.error(`${plural(result.failed.length, "song")} could not be removed: ${result.failed.slice(0, 3).join("; ")}`);
        }
      }
      const removed = new Set(gone);
      setTracks((items) => items.filter((item) => !removed.has(item.id)));
      setPlaylists(await playlistStore.forgetTracks(gone));

      const hidden = stored.filter((track) => track.sourceId !== "music" && removed.has(track.id)).map((track) => track.id);
      if (hidden.length && api.restoreHidden) {
        const restore = api.restoreHidden;
        toast.info(`Removed ${plural(gone.length, "song")}.`, {
          actionLabel: "Undo",
          onAction: () => void (async () => {
            showTracks(await restore(hidden));
            const back = new Set(hidden);
            for (const {id, places} of memberships) {
              await playlistStore.editTracks(id, (trackIds) => {
                const next = trackIds.filter((trackId) => !back.has(trackId));
                for (const place of places) if (back.has(place.id)) next.splice(place.index, 0, place.id);
                return next;
              });
            }
            setPlaylists(playlistStore.list());
          })().catch(fail),
        });
      } else if (gone.length) {
        toast.info(isTauri && stored.length
          ? `Moved ${plural(gone.length, "song")} to ${removalDestination}.`
          : `Removed ${plural(gone.length, "song")}.`);
      }
    } catch (cause) {
      fail(cause);
    }
  });

  const clear = useEvent(async () => {
    try {
      if (cloud.current) {
        await clientLibrary.clear();
      } else {
        const result = await api.clearLibrary();
        setWatchFolders(result.watchFolders);
        if (result.failedManagedFiles.length) {
          toast.error(`${plural(result.failedManagedFiles.length, "file")} could not be moved to ${removalDestination}.`);
        }
      }
      playlistStore.clearLocal();
      setPlaylists(await playlistStore.load());
      setTracks(cloud.current ? [] : await api.tracks());
    } catch (cause) {
      fail(cause);
      await refresh().catch(fail);
    }
  });

  const withWatchFolders = useEvent(async (change: () => Promise<WatchFolder[]>) => {
    setWatchBusy(true);
    try {
      setWatchFolders(await change());
      showTracks(await api.tracks());
      return true;
    } catch (cause) {
      fail(cause);
      return false;
    } finally {
      setWatchBusy(false);
    }
  });

  /** Change playlists and show the stored result, also after a failure. */
  const editPlaylists = useCallback(async <T,>(change: () => Promise<T>): Promise<T | null> => {
    try {
      return await change();
    } catch (cause) {
      fail(cause);
      return null;
    } finally {
      setPlaylists(playlistStore.list());
    }
  }, []);

  const toggleFavorites = useCallback((ids: string[]) => editPlaylists(async () => {
    if (!ids.length) return;
    const favorites = findFavorites(playlistStore.list());
    if (!favorites) {
      await playlistStore.create(FAVORITES_NAME, applyFavorites([], ids), "favorites");
    } else {
      const removing = ids.every((id) => favorites.trackIds.includes(id));
      await playlistStore.editTracks(favorites.id, (current) => applyFavorites(current, ids), {kind: "favorites"});
      if (ids.length > 1) toast.info(removing ? "Removed from favorites." : "Added to favorites.");
    }
  }), [editPlaylists]);

  const addToPlaylist = useCallback((playlistId: string, ids: string[]) => editPlaylists(async () => {
    const playlist = playlistStore.get(playlistId);
    if (!playlist) return;
    const fresh = ids.filter((id) => !playlist.trackIds.includes(id));
    if (!fresh.length) {
      toast.info(`Already in “${playlist.name}”.`);
      return;
    }
    await playlistStore.editTracks(playlistId, (current) => [...current, ...fresh.filter((id) => !current.includes(id))]);
    toast.info(`Added ${plural(fresh.length, "song")} to “${playlist.name}”.`);
  }), [editPlaylists]);

  return {
    tracks,
    tracksById: useMemo(() => new Map(tracks.map((track) => [track.id, track])), [tracks]),
    /** Without the songs that were only opened from outside. */
    libraryTracks: useMemo(() => (tracks.some((t) => t.external) ? tracks.filter((t) => !t.external) : tracks), [tracks]),
    playlists,
    favoriteIds: useMemo(() => favoriteIdSet(playlists), [playlists]),
    watchFolders,
    musicDirectory,
    cloudMode,
    ready,
    importing,
    watchBusy,
    refresh,
    mergeTracks,
    setQuality,
    importFiles,
    importPaths,
    importFolder,
    browseFolder,
    openExternal,
    updateTracks,
    removeTracks,
    clear,
    addWatchFolder: useCallback((path: string) => withWatchFolders(() => api.addWatchFolder(path)), [withWatchFolders]),
    removeWatchFolder: useCallback((id: string) => withWatchFolders(() => api.removeWatchFolder(id)), [withWatchFolders]),
    editPlaylists,
    toggleFavorites,
    addToPlaylist,
  };
}

export type LibraryApi = ReturnType<typeof useLibrary>;
