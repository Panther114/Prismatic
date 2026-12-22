import type {Playlist} from "../types";
import {api, type PlaylistPatch} from "../api";

const STORAGE_KEY = "prismatic.playlists";

function randomId() {
  return globalThis.crypto?.randomUUID?.().slice(0, 10) || `pl${Date.now().toString(36)}`;
}

const nowIso = () => new Date().toISOString();

function readLocal(): Playlist[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]") as Playlist[];
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((p) => p && typeof p.id === "string" && typeof p.name === "string" && Array.isArray(p.trackIds));
  } catch {
    return [];
  }
}

function writeLocal(list: Playlist[]) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(list));
  } catch {
    // Quota or private mode: the lists stay in memory.
  }
}

/**
 * Playlists live on disk in local mode and in the browser in cloud mode. In
 * local mode a failed write is reported, never redirected to the browser,
 * where it would be lost. Changes run one after another, and each reads the
 * list as the previous change left it.
 */
export class PlaylistStore {
  private mode: "local" | "cloud" = "cloud";
  private cache: Playlist[] = [];
  private pending: Promise<unknown> = Promise.resolve();

  setMode(mode: "local" | "cloud") {
    this.mode = mode;
  }

  list() {
    return [...this.cache];
  }

  get(id: string) {
    return this.cache.find((p) => p.id === id) || null;
  }

  private serial<T>(run: () => Promise<T>): Promise<T> {
    const result = this.pending.then(run, run);
    this.pending = result.catch(() => undefined);
    return result;
  }

  load() {
    return this.serial(async () => {
      if (this.mode === "cloud") {
        this.cache = readLocal();
        return this.list();
      }
      let disk = await api.playlists();
      const browser = readLocal();
      if (!disk.length && browser.length) {
        // One-time move of playlists made in the browser before disk storage existed.
        for (const {name, trackIds, kind} of browser) await api.createPlaylist({name, trackIds, kind});
        disk = await api.playlists();
        writeLocal([]);
      }
      this.cache = disk;
      return this.list();
    });
  }

  create(name: string, trackIds: string[] = [], kind: Playlist["kind"] = "regular") {
    return this.serial(async () => {
      const body = {name: name.trim() || "New playlist", trackIds: [...trackIds], ...(kind ? {kind} : {})};
      const created: Playlist = this.mode === "local"
        ? await api.createPlaylist(body)
        : {id: `pl-${randomId()}`, ...body, createdAt: nowIso(), updatedAt: nowIso()};
      this.cache = [...this.cache, created];
      if (this.mode === "cloud") writeLocal(this.cache);
      return created;
    });
  }

  private async apply(id: string, patch: PlaylistPatch) {
    const existing = this.get(id);
    if (!existing) return null;
    const name = patch.name?.trim() || existing.name;
    const updated: Playlist = this.mode === "local"
      ? await api.updatePlaylist(id, {...patch, name})
      : {...existing, ...patch, name, updatedAt: nowIso()};
    this.cache = this.cache.map((p) => (p.id === id ? updated : p));
    if (this.mode === "cloud") writeLocal(this.cache);
    return updated;
  }

  update(id: string, patch: PlaylistPatch) {
    return this.serial(() => this.apply(id, patch));
  }

  /** Change the tracks starting from their latest saved state. */
  editTracks(id: string, change: (trackIds: string[]) => string[], patch: Omit<PlaylistPatch, "trackIds"> = {}) {
    return this.serial(async () => {
      const existing = this.get(id);
      return existing ? this.apply(id, {...patch, trackIds: change(existing.trackIds)}) : null;
    });
  }

  remove(id: string) {
    return this.serial(async () => {
      if (this.mode === "local") {
        this.cache = await api.deletePlaylist(id);
      } else {
        this.cache = this.cache.filter((p) => p.id !== id);
        writeLocal(this.cache);
      }
      return this.list();
    });
  }

  clearLocal() {
    this.cache = [];
    writeLocal([]);
  }

  /** Drop songs that left the library. On disk the library does this itself. */
  forgetTracks(trackIds: string[]) {
    return this.serial(async () => {
      if (this.mode === "local") {
        this.cache = await api.playlists();
      } else {
        const gone = new Set(trackIds);
        this.cache = this.cache.map((p) => p.trackIds.some((id) => gone.has(id))
          ? {...p, trackIds: p.trackIds.filter((id) => !gone.has(id)), updatedAt: nowIso()}
          : p);
        writeLocal(this.cache);
      }
      return this.list();
    });
  }
}

export const playlistStore = new PlaylistStore();
