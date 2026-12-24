import {convertFileSrc, invoke} from "@tauri-apps/api/core";
import {open} from "@tauri-apps/plugin-dialog";
import {openPath, revealItemInDir} from "@tauri-apps/plugin-opener";
import type {FoundDetails, SongSearch} from "./lib/songDetails";
import type {Playlist, PlayerPrefs, Track, TrackEdit, TrackQuality, WatchFolder} from "./types";

/** One artwork search result. Load both URLs through fetchCoverImage. */
export type CoverCandidate = {
  source: string;
  title: string;
  artist: string;
  album: string;
  thumbnailUrl: string;
  url: string;
  size: number;
  score: number;
};

/** Desktop-only artwork and analysis features. */
export interface ArtworkBackend {
  searchCovers(title: string, artist: string, query?: string): Promise<CoverCandidate[]>;
  /** Artwork or thumbnail as a data URL. */
  fetchCoverImage(url: string): Promise<string>;
  /** Current artwork of the track as a data URL, or null. */
  currentCover(id: string): Promise<string | null>;
  /** Ask the user for an image file; resolves to a data URL, or null when cancelled. */
  pickImageFile(): Promise<string | null>;
  setTrackCover(id: string, imageDataUrl: string): Promise<Track>;
  resetTrackCover(id: string): Promise<Track>;
  trackAnalysis(id: string): Promise<TrackQuality>;
}

/** Lyrics storage and lookup. Answers of the services are passed on unread; see lib/lyrics. */
export interface LyricsBackend {
  load(id: string): Promise<{saved: unknown; file?: string | null; embedded?: string | null}>;
  /** Null forgets the stored lyrics. */
  save(id: string, lyrics: unknown): Promise<void>;
  search(title: string, artist: string, query?: string): Promise<{lrclib: unknown; netease: unknown; /** Every request was answered. */ complete: boolean}>;
  /** Text of one NetEase song. */
  fetch(id: number): Promise<unknown>;
}

/** Desktop only: song details from internet catalogues; see lib/songDetails. */
export interface DetailsBackend {
  search(title: string, artist: string): Promise<SongSearch>;
  /** `name` is the title in the file that a found title replaces. */
  save(id: string, name: string, found: FoundDetails, retryAt: number): Promise<Track>;
  /** Show the songs as they are in their files and do not look them up again. */
  discard(ids: string[]): Promise<Track[]>;
}

export type HealthInfo = {
  ok: boolean;
  name?: string;
  mode: "local" | "cloud";
  clientExport: boolean;
  port?: number;
  desktop?: boolean;
  version?: string | null;
  distOk?: boolean;
  distMarker?: string;
  appRoot?: string;
};

export type LibraryMeta = {
  generation: number;
  watchFolders: WatchFolder[];
  musicDirectory: string;
  dataRoot?: string;
  offlineRoot?: string;
  mode?: "local" | "cloud";
  clientExport?: boolean;
  sharedLibrary?: boolean;
  offlineOnly?: boolean;
  /** Problems found while reading the stored library, each reported once. */
  notices?: string[];
};

export type UpdateResult = {tracks: Track[]; failed: string[]};
export type RemoveResult = {tracks: Track[]; removed: string[]; failed: string[]};
export type ImportResult = {
  tracks: Track[];
  /** Library ids of the chosen files, including those that were already present. */
  ids: string[];
  added: number;
  duplicates: number;
  failed: string[];
};
export type PlaylistPatch = {name?: string; trackIds?: string[]; kind?: Playlist["kind"]};

/** Desktop only: write an exported video straight into the output folder. */
export interface ExportBackend {
  /** Append a block; `first` starts the file and `offset` overwrites earlier bytes. */
  write(session: string, chunk: Uint8Array, options?: {first?: boolean; offset?: number}): Promise<void>;
  /** Full path of the finished file. */
  finish(session: string, fileName: string): Promise<string>;
  /** Delete what a cancelled or failed export has written. */
  discard(session: string): Promise<void>;
}

export type PlayerPrefsDto = PlayerPrefs;

export type LibraryClearResult = {
  tracks: Track[];
  playlists: Playlist[];
  watchFolders: WatchFolder[];
  deletedManagedFiles: number;
  preservedExternalFiles: number;
  failedManagedFiles: string[];
};

export interface PlatformBackend {
  readonly kind: "web" | "tauri";
  readonly lyrics: LyricsBackend;
  health(): Promise<HealthInfo>;
  tracks(): Promise<Track[]>;
  libraryMeta(): Promise<LibraryMeta>;
  updateTracks(ids: string[], edit: TrackEdit, writeFiles?: boolean): Promise<UpdateResult>;
  removeTracks(ids: string[]): Promise<RemoveResult>;
  /** Undo for removed songs whose files stay in a watched folder. */
  restoreHidden?(ids: string[]): Promise<Track[]>;
  clearLibrary(): Promise<LibraryClearResult>;
  /** Import files; on desktop without arguments the user picks them. Null when cancelled. */
  importAudio(files?: FileList | File[]): Promise<ImportResult | null>;
  importFolder(folderPath: string, maxDepth?: number): Promise<ImportResult>;
  watchFolders(): Promise<WatchFolder[]>;
  addWatchFolder(folderPath: string): Promise<WatchFolder[]>;
  removeWatchFolder(id: string): Promise<WatchFolder[]>;
  browseWatchFolder(): Promise<{path: string | null; cancelled?: boolean}>;
  openOutput(): Promise<unknown>;
  playerPrefs(): Promise<PlayerPrefsDto>;
  savePlayerPrefs(prefs: PlayerPrefsDto): Promise<PlayerPrefsDto>;
  playlists(): Promise<Playlist[]>;
  createPlaylist(body: PlaylistPatch & {name: string}): Promise<Playlist>;
  updatePlaylist(id: string, body: PlaylistPatch): Promise<Playlist>;
  deletePlaylist(id: string): Promise<Playlist[]>;
  /** Desktop only: copy files or folders into the library. */
  importPaths?(paths: string[], maxDepth?: number): Promise<ImportResult>;
  /** Desktop only: make files playable without copying them into the library. */
  openExternal?(paths: string[]): Promise<Track[]>;
  /** Desktop only: name of the current playback device. */
  outputDevice?(): Promise<string | null>;
  reveal?(path: string): Promise<void>;
  exports?: ExportBackend;
  /** Desktop only: artwork search/editing and measured quality. */
  artwork?: ArtworkBackend;
  details?: DetailsBackend;
}


async function json<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const text = await response.text();
  let body: unknown = null;
  if (text) {
    try {
      body = JSON.parse(text) as unknown;
    } catch {
      const snippet = text.replace(/\s+/g, " ").slice(0, 140);
      throw new Error(
        response.ok
          ? `Invalid JSON from ${url}: ${snippet}`
          : `Request failed (${response.status}) for ${url}: ${snippet}`,
      );
    }
  }
  if (!response.ok) {
    const error = (body as {error?: string} | null)?.error;
    throw new Error(error || `Request failed (${response.status})`);
  }
  return body as T;
}

type ServerImport = {tracks: Track[]; imported: string[]; skipped: number};

function importResult({tracks, imported, skipped}: ServerImport): ImportResult {
  const names = new Set(imported);
  return {
    tracks,
    ids: tracks.filter((track) => names.has(track.fileName) || names.has(track.relativePath)).map((track) => track.id),
    added: imported.length,
    duplicates: skipped,
    failed: [],
  };
}

const lyricsKey = (id: string) => `prismatic.lyrics.${id}`;

/** Browsers may ask LRCLIB directly; NetEase does not allow requests from other pages. */
const webLyrics: LyricsBackend = {
  async load(id) {
    try {
      return {saved: JSON.parse(localStorage.getItem(lyricsKey(id)) ?? "null") as unknown};
    } catch {
      return {saved: null};
    }
  },
  async save(id, lyrics) {
    if (lyrics) localStorage.setItem(lyricsKey(id), JSON.stringify(lyrics));
    else localStorage.removeItem(lyricsKey(id));
  },
  async search(title, artist, query) {
    const params: Record<string, string> = query ? {q: query} : {track_name: title, artist_name: artist};
    const signal = AbortSignal.timeout(15_000);
    return {lrclib: await json<unknown>(`https://lrclib.net/api/search?${new URLSearchParams(params)}`, {signal}), netease: null, complete: true};
  },
  fetch: () => Promise.resolve(null),
};

class WebBackend implements PlatformBackend {
  readonly kind = "web" as const;
  readonly lyrics = webLyrics;
  health = () => json<HealthInfo>("/api/health");
  tracks = () => json<Track[]>("/api/tracks");
  libraryMeta = () => json<LibraryMeta>("/api/library/meta");
  updateTracks = (ids: string[], edit: TrackEdit) => json<UpdateResult>("/api/tracks", {
    method: "PATCH",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({ids, ...edit}),
  });
  removeTracks = (ids: string[]) => json<RemoveResult>("/api/tracks", {
    method: "DELETE",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({ids}),
  });
  clearLibrary = () => json<LibraryClearResult>("/api/library", {method: "DELETE"});
  async importAudio(files: FileList | File[] = []) {
    if (!files.length) return null;
    const form = new FormData();
    Array.from(files).forEach((file) => form.append("audio", file));
    return importResult(await json<ServerImport>("/api/import", {method: "POST", body: form}));
  }
  importFolder = async (folderPath: string, maxDepth = 0) =>
    importResult(await json<ServerImport>("/api/import-folder", {
      method: "POST",
      headers: {"Content-Type": "application/json"},
      body: JSON.stringify({path: folderPath, maxDepth}),
    }));
  watchFolders = () => json<WatchFolder[]>("/api/watch-folders");
  addWatchFolder = (folderPath: string) => json<WatchFolder[]>("/api/watch-folders", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({path: folderPath}),
  });
  removeWatchFolder = (id: string) => json<WatchFolder[]>(`/api/watch-folders/${encodeURIComponent(id)}`, {method: "DELETE"});
  browseWatchFolder = () => json<{path: string | null; cancelled?: boolean}>("/api/watch-folders/browse", {method: "POST"});
  openOutput = () => fetch("/api/open-output", {method: "POST"});
  playerPrefs = () => json<PlayerPrefsDto>("/api/player-prefs");
  savePlayerPrefs = (prefs: PlayerPrefsDto) => json<PlayerPrefsDto>("/api/player-prefs", {
    method: "PUT",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(prefs),
  });
  playlists = () => json<Playlist[]>("/api/playlists");
  createPlaylist = (body: PlaylistPatch & {name: string}) => json<Playlist>("/api/playlists", {
    method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(body),
  });
  updatePlaylist = (id: string, body: PlaylistPatch) => json<Playlist>(`/api/playlists/${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify(body),
  });
  deletePlaylist = (id: string) => json<Playlist[]>(`/api/playlists/${encodeURIComponent(id)}`, {method: "DELETE"});
}

type DesktopTrack = Omit<Track, "mediaUrl" | "coverUrl"> & {
  mediaPath: string;
  coverPath?: string | null;
};

const audioFilters = [{
  name: "Audio",
  extensions: ["mp3", "wav", "flac", "m4a", "aac", "ogg", "opus"],
}];

function mapDesktopTrack(track: DesktopTrack): Track {
  return {
    ...track,
    mediaUrl: convertFileSrc(track.mediaPath),
    coverUrl: track.coverPath ? convertFileSrc(track.coverPath) : "/music-note.svg",
  };
}

type WithDesktopTracks<T> = Omit<T, "tracks"> & {tracks: DesktopTrack[]};

const mapTracks = <T extends {tracks: DesktopTrack[]}>(result: T) => ({...result, tracks: result.tracks.map(mapDesktopTrack)});

const imageFilters = [{name: "Images", extensions: ["jpg", "jpeg", "png", "webp"]}];

const tauriArtwork: ArtworkBackend = {
  searchCovers: (title, artist, query) => invoke<CoverCandidate[]>("search_covers", {title, artist, query: query ?? null}),
  fetchCoverImage: (url) => invoke<string>("fetch_cover_image", {url}),
  currentCover: (id) => invoke<string | null>("current_cover", {id}),
  async pickImageFile() {
    const selection = await open({multiple: false, directory: false, filters: imageFilters});
    if (!selection) return null;
    return invoke<string>("read_image_file", {path: String(selection)});
  },
  setTrackCover: async (id, image) => mapDesktopTrack(await invoke<DesktopTrack>("set_track_cover", {id, image})),
  resetTrackCover: async (id) => mapDesktopTrack(await invoke<DesktopTrack>("reset_track_cover", {id})),
  trackAnalysis: (id) => invoke<TrackQuality>("track_analysis", {id}),
};

class TauriBackend implements PlatformBackend {
  readonly kind = "tauri" as const;
  readonly lyrics: LyricsBackend = {
    load: (id) => invoke("track_lyrics", {id}),
    save: (id, lyrics) => invoke("save_lyrics", {id, lyrics}),
    search: (title, artist, query) => invoke("search_lyrics", {title, artist, query: query ?? null}),
    fetch: (id) => invoke("fetch_lyrics", {id}),
  };
  readonly artwork = tauriArtwork;
  readonly details: DetailsBackend = {
    search: (title, artist) => invoke<SongSearch>("search_songs", {title, artist}),
    save: async (id, name, found, retryAt) => mapDesktopTrack(await invoke<DesktopTrack>("save_details", {id, name, found, retryAt})),
    discard: async (ids) => (await invoke<DesktopTrack[]>("discard_details", {ids})).map(mapDesktopTrack),
  };
  health = () => invoke<HealthInfo>("health");
  async tracks() {
    return (await invoke<DesktopTrack[]>("tracks")).map(mapDesktopTrack);
  }
  libraryMeta = () => invoke<LibraryMeta>("library_meta");
  async updateTracks(ids: string[], edit: TrackEdit, writeFiles = false) {
    return mapTracks(await invoke<WithDesktopTracks<UpdateResult>>("update_tracks", {ids, edit, writeFiles}));
  }
  async removeTracks(ids: string[]) {
    return mapTracks(await invoke<WithDesktopTracks<RemoveResult>>("remove_tracks", {ids}));
  }
  async restoreHidden(ids: string[]) {
    return (await invoke<DesktopTrack[]>("restore_hidden", {ids})).map(mapDesktopTrack);
  }
  async clearLibrary() {
    return mapTracks(await invoke<WithDesktopTracks<LibraryClearResult>>("clear_library"));
  }
  async importAudio() {
    const selection = await open({multiple: true, directory: false, filters: audioFilters});
    if (!selection) return null;
    return this.importPaths(Array.isArray(selection) ? selection : [selection]);
  }
  importFolder = (folderPath: string, maxDepth = 0) => this.importPaths([folderPath], maxDepth);
  async importPaths(files: string[], depth?: number) {
    return mapTracks(await invoke<WithDesktopTracks<ImportResult>>("import_paths", {files, depth: depth ?? null}));
  }
  async openExternal(files: string[]) {
    return (await invoke<DesktopTrack[]>("open_external", {files})).map(mapDesktopTrack);
  }
  outputDevice = () => invoke<string | null>("output_device");
  reveal = (path: string) => revealItemInDir(path);
  readonly exports: ExportBackend = {
    write: (session, chunk, {first, offset} = {}) => invoke<void>("write_export_chunk", chunk, {
      headers: {
        "x-session": session,
        ...(first ? {"x-first": "1"} : {}),
        ...(offset === undefined ? {} : {"x-offset": String(offset)}),
      },
    }),
    finish: (session, fileName) => invoke<string>("finish_export", {session, fileName}),
    discard: (session) => invoke<void>("discard_export", {session}),
  };
  async watchFolders() {
    return (await this.libraryMeta()).watchFolders;
  }
  addWatchFolder = (folderPath: string) => invoke<WatchFolder[]>("add_watch_folder", {folderPath});
  removeWatchFolder = (id: string) => invoke<WatchFolder[]>("remove_watch_folder", {id});
  async browseWatchFolder() {
    const selection = await open({multiple: false, directory: true});
    return selection ? {path: String(selection)} : {path: null, cancelled: true};
  }
  async openOutput() {
    return openPath(await invoke<string>("output_directory"));
  }
  playerPrefs = () => invoke<PlayerPrefsDto>("player_prefs");
  savePlayerPrefs = (prefs: PlayerPrefsDto) => invoke<PlayerPrefsDto>("save_player_prefs", {prefs});
  playlists = () => invoke<Playlist[]>("playlists");
  createPlaylist = (body: PlaylistPatch & {name: string}) =>
    invoke<Playlist>("create_playlist", {...body, trackIds: body.trackIds ?? []});
  updatePlaylist = (id: string, body: PlaylistPatch) => invoke<Playlist>("update_playlist", {id, ...body});
  deletePlaylist = (id: string) => invoke<Playlist[]>("delete_playlist", {id});
}

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
export const removalDestination = !isTauri ? "the removed folder" :
  /Windows/i.test(navigator.userAgent) ? "the Recycle Bin" : "the hidden .prismatic-trash folder beside each file";
export const api: PlatformBackend = isTauri ? new TauriBackend() : new WebBackend();
