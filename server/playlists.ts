import {promises as fs} from "node:fs";
import path from "node:path";
import {createHash, randomBytes} from "node:crypto";
import {readState, writeState} from "./state.js";

export type Playlist = {
  id: string;
  name: string;
  trackIds: string[];
  /** The built-in favorites list; its name is only a label. */
  kind?: "favorites" | "regular";
  createdAt: string;
  updatedAt: string;
};

function nowIso() {
  return new Date().toISOString();
}

function newId() {
  return createHash("sha1").update(randomBytes(16)).digest("hex").slice(0, 12);
}

export class PlaylistRepository {
  private cache: Playlist[] | null = null;
  private cacheStamp: string | null = null;

  constructor(private readonly stateDirectory: string) {}

  private get filePath() {
    return path.join(this.stateDirectory, "playlists.json");
  }

  private async read(): Promise<Playlist[]> {
    const stat = await fs.stat(this.filePath).catch(() => null);
    const stamp = stat ? `${stat.mtimeMs}:${stat.size}` : null;
    if (this.cache && this.cacheStamp === stamp) return this.cache;
    const raw = await readState<Playlist[]>(this.filePath, []);
    this.cache = Array.isArray(raw)
      ? raw.filter((p) => p && typeof p.id === "string" && Array.isArray(p.trackIds))
      : [];
    this.cacheStamp = stamp;
    return this.cache;
  }

  private async write(list: Playlist[]) {
    await writeState(this.filePath, list);
    const stat = await fs.stat(this.filePath).catch(() => null);
    this.cache = list;
    this.cacheStamp = stat ? `${stat.mtimeMs}:${stat.size}` : null;
  }

  async list() {
    return [...(await this.read())];
  }

  async create(input: {name: string; trackIds?: string[]; kind?: unknown}) {
    const list = await this.read();
    const playlist: Playlist = {
      id: `pl-${newId()}`,
      name: (input.name || "New playlist").trim() || "New playlist",
      trackIds: Array.isArray(input.trackIds) ? input.trackIds.map(String) : [],
      ...(input.kind === "favorites" ? {kind: "favorites" as const} : input.kind === "regular" ? {kind: "regular" as const} : {}),
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    await this.write([...list, playlist]);
    return playlist;
  }

  async update(id: string, patch: {name?: string; trackIds?: string[]; kind?: unknown}) {
    const list = await this.read();
    const index = list.findIndex((p) => p.id === id);
    if (index < 0) return null;
    const current = list[index];
    const updated: Playlist = {
      ...current,
      name: patch.name !== undefined ? (String(patch.name).trim() || current.name) : current.name,
      trackIds: patch.trackIds !== undefined && Array.isArray(patch.trackIds)
        ? patch.trackIds.map(String)
        : current.trackIds,
      ...(patch.kind === "favorites" ? {kind: "favorites" as const} : {}),
      updatedAt: nowIso(),
    };
    const next = [...list];
    next[index] = updated;
    await this.write(next);
    return updated;
  }

  async remove(id: string) {
    const list = await this.read();
    const next = list.filter((p) => p.id !== id);
    if (next.length === list.length) return null;
    await this.write(next);
    return next;
  }

  async clear() {
    await this.write([]);
    return [];
  }

  async stripTracks(trackIds: string[]) {
    const gone = new Set(trackIds);
    const list = await this.read();
    let changed = false;
    const next = list.map((p) => {
      if (!p.trackIds.some((id) => gone.has(id))) return p;
      changed = true;
      return {...p, trackIds: p.trackIds.filter((id) => !gone.has(id)), updatedAt: nowIso()};
    });
    if (changed) await this.write(next);
    return next;
  }
}
