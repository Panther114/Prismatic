import type {Track, TrackEdit} from "../types";
import {
  idbDeleteTrack,
  idbClearTracks,
  idbGetTrackAudio,
  idbGetTrackCover,
  idbListTrackMetadata,
  idbPutTrack,
  type StoredClientTrack,
} from "./clientIdb";

const AUDIO_EXT = /\.(mp3|wav|flac|m4a|aac|ogg|opus)$/i;

function randomId() {
  return globalThis.crypto?.randomUUID?.().slice(0, 10) || `t${Date.now().toString(36)}`;
}

function baseName(fileName: string) {
  return fileName.replace(/\.[^.]+$/, "").replace(/[_-]+/g, " ").trim() || "Untitled";
}

/** Length from the container; decoding the whole song would freeze the page. */
function readDuration(url: string): Promise<number> {
  return new Promise((resolve) => {
    const probe = new Audio();
    const finish = () => {
      resolve(Number.isFinite(probe.duration) ? probe.duration : 0);
      probe.removeAttribute("src");
    };
    probe.preload = "metadata";
    probe.onloadedmetadata = finish;
    probe.onerror = finish;
    probe.src = url;
  });
}

async function tryCoverBlob(file: File): Promise<{url: string; buffer?: ArrayBuffer; type?: string}> {
  try {
    const {parseBlob} = await import("music-metadata");
    const meta = await parseBlob(file);
    const pic = meta.common.picture?.[0];
    if (!pic?.data) return {url: "/music-note.svg"};
    const bytes = pic.data instanceof Uint8Array ? pic.data : new Uint8Array(pic.data as ArrayBuffer);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const type = pic.format || "image/jpeg";
    const blob = new Blob([copy], {type});
    return {url: URL.createObjectURL(blob), buffer: copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength), type};
  } catch {
    return {url: "/music-note.svg"};
  }
}

export type ClientTrackExtras = {
  file?: File;
  objectUrls: string[];
};

/** In-browser track store for cloud / client-only mode (no server disk). */
export class ClientLibrary {
  private tracks: Track[] = [];
  private extras = new Map<string, ClientTrackExtras>();
  /** Serialize IndexedDB mutations per track so deletes/clears cannot be
   * overtaken by an earlier fire-and-forget import/update write. */
  private writes = new Map<string, Promise<void>>();
  private mutationVersion = new Map<string, number>();
  private clearInFlight: Promise<void> | null = null;
  private hydrated = false;

  list() {
    return [...this.tracks];
  }

  getExtras(id: string) {
    return this.extras.get(id);
  }

  /** Restore tracks from IndexedDB (cloud offline). */
  async hydrate() {
    if (this.hydrated) return this.list();
    this.hydrated = true;
    if (typeof indexedDB === "undefined") return this.list();
    try {
      const stored = await idbListTrackMetadata();
      for (const row of stored) {
        if (this.tracks.some((t) => t.id === row.id)) continue;
        const track: Track = {
          id: row.id,
          sourceId: "browser",
          fileName: row.fileName,
          relativePath: row.fileName,
          folder: "Browser",
          mediaUrl: `client-audio:${row.id}`,
          coverUrl: "/music-note.svg",
          title: row.title,
          artist: row.artist,
          album: row.album,
          duration: row.duration,
          bitrate: row.bitrate ?? null,
          format: row.format,
          clientOnly: true,
        };
        this.tracks.push(track);
        this.extras.set(row.id, {objectUrls: []});
      }
    } catch (error) {
      console.warn("Client library hydrate failed", error);
    }
    return this.list();
  }

  /** Load only the selected track's bytes and cover into memory. */
  async materialize(id: string): Promise<Track | null> {
    const track = this.tracks.find((item) => item.id === id);
    const extras = this.extras.get(id);
    if (!track || !extras) return null;
    if (!track.mediaUrl.startsWith("client-audio:")) return {...track};
    const [audio, cover] = await Promise.all([idbGetTrackAudio(id), idbGetTrackCover(id)]);
    if (!audio) return null;
    const audioBlob = new Blob([audio.audio], {type: audio.audioType || "audio/mpeg"});
    const file = new File([audioBlob], audio.fileName, {type: audio.audioType || "audio/mpeg"});
    const mediaUrl = URL.createObjectURL(audioBlob);
    const objectUrls = [mediaUrl];
    let coverUrl = "/music-note.svg";
    if (cover?.cover?.byteLength) {
      const coverBlob = new Blob([cover.cover], {type: cover.coverType || "image/jpeg"});
      coverUrl = URL.createObjectURL(coverBlob);
      objectUrls.push(coverUrl);
    }
    extras.file = file;
    extras.objectUrls.push(...objectUrls);
    track.mediaUrl = mediaUrl;
    track.coverUrl = coverUrl;
    return {...track};
  }

  private bumpMutation(id: string) {
    const next = (this.mutationVersion.get(id) || 0) + 1;
    this.mutationVersion.set(id, next);
    return next;
  }

  private queuePersist(id: string) {
    const version = this.bumpMutation(id);
    const previous = this.writes.get(id) || Promise.resolve();
    const clearBarrier = this.clearInFlight || Promise.resolve();
    const pending = Promise.allSettled([previous, clearBarrier])
      .then(() => this.persist(id, version));
    this.writes.set(id, pending);
    const cleanup = () => {
      if (this.writes.get(id) === pending) this.writes.delete(id);
    };
    void pending.then(cleanup, cleanup);
  }

  private async persist(id: string, version: number) {
    if (this.mutationVersion.get(id) !== version) return;
    const track = this.tracks.find((t) => t.id === id);
    const extras = this.extras.get(id);
    if (!track || !extras?.file) return;
    const file = extras.file;
    try {
      const audio = await file.arrayBuffer();
      let cover: ArrayBuffer | undefined;
      let coverType: string | undefined;
      if (track.coverUrl.startsWith("blob:")) {
        try {
          const res = await fetch(track.coverUrl);
          const blob = await res.blob();
          cover = await blob.arrayBuffer();
          coverType = blob.type || "image/jpeg";
        } catch {
          // ignore cover
        }
      }
      const record: StoredClientTrack = {
        id: track.id,
        fileName: track.fileName,
        title: track.title,
        artist: track.artist,
        album: track.album,
        duration: track.duration,
        format: track.format,
        bitrate: track.bitrate,
        audio,
        audioType: file.type || "audio/mpeg",
        cover,
        coverType,
      };
      if (this.mutationVersion.get(id) !== version) return;
      await idbPutTrack(record);
    } catch (error) {
      console.warn("Client library persist failed", error);
    }
  }

  async importFiles(files: FileList | File[]): Promise<{tracks: Track[]; ids: string[]; added: number; duplicates: number; failed: string[]}> {
    const list = Array.from(files).filter((file) => AUDIO_EXT.test(file.name) || file.type.startsWith("audio/"));
    if (!list.length) throw new Error("No supported audio files selected");

    const imported: string[] = [];
    let skipped = 0;

    for (const file of list) {
      // Skip exact re-imports: same file name + same byte size already in the browser library.
      const existing = this.tracks.find((track) => track.fileName === file.name);
      if (existing) {
        const extras = this.extras.get(existing.id);
        if (extras?.file && extras.file.size === file.size) {
          skipped += 1;
          continue;
        }
      }

      const mediaUrl = URL.createObjectURL(file);
      const cover = await tryCoverBlob(file);
      const objectUrls = cover.url.startsWith("blob:") ? [mediaUrl, cover.url] : [mediaUrl];
      let title = baseName(file.name);
      let artist = "Unknown Artist";
      let album = "";
      let bitrate: number | null = null;
      let duration = 0;
      try {
        const {parseBlob} = await import("music-metadata");
        const meta = await parseBlob(file);
        title = meta.common.title || title;
        artist = meta.common.artist || artist;
        album = meta.common.album || "";
        duration = meta.format.duration || 0;
        if (meta.format.bitrate && Number.isFinite(meta.format.bitrate)) {
          bitrate = Math.round(meta.format.bitrate);
        }
      } catch {
        // Filename fallback is fine.
      }
      if (!duration) duration = await readDuration(mediaUrl);
      const id = `local-${randomId()}`;
      const track: Track = {
        id,
        sourceId: "browser",
        fileName: file.name,
        relativePath: file.name,
        folder: "Browser",
        mediaUrl,
        coverUrl: cover.url,
        title,
        artist,
        album,
        duration,
        bitrate,
        format: (file.name.split(".").pop() || "audio").toUpperCase(),
        clientOnly: true,
      };
      this.tracks.push(track);
      this.extras.set(id, {file, objectUrls});
      this.queuePersist(id);
      imported.push(id);
    }
    return {tracks: this.list(), ids: imported, added: imported.length, duplicates: skipped, failed: []};
  }

  update(id: string, edit: TrackEdit) {
    const track = this.tracks.find((item) => item.id === id);
    if (!track) return null;
    track.title = edit.title?.trim() || track.title;
    track.artist = edit.artist?.trim() || track.artist;
    track.album = edit.album?.trim() ?? track.album;
    this.queuePersist(id);
    return {...track};
  }

  remove(id: string) {
    const version = this.bumpMutation(id);
    const previous = this.writes.get(id) || Promise.resolve();
    const clearBarrier = this.clearInFlight || Promise.resolve();
    const extras = this.extras.get(id);
    if (extras) {
      for (const url of extras.objectUrls) URL.revokeObjectURL(url);
      this.extras.delete(id);
    }
    this.tracks = this.tracks.filter((track) => track.id !== id);
    const pending = Promise.allSettled([previous, clearBarrier])
      .then(() => {
        if (this.mutationVersion.get(id) !== version) return;
        return idbDeleteTrack(id);
      })
      .catch(() => undefined);
    this.writes.set(id, pending);
    const cleanup = () => {
      if (this.writes.get(id) === pending) this.writes.delete(id);
    };
    void pending.then(cleanup, cleanup);
    return this.list();
  }

  async clear() {
    const ids = new Set([...this.tracks.map((track) => track.id), ...this.writes.keys()]);
    for (const id of ids) this.bumpMutation(id);
    for (const extras of this.extras.values()) {
      for (const url of extras.objectUrls) URL.revokeObjectURL(url);
    }
    this.extras.clear();
    this.tracks = [];
    const previousWrites = [...this.writes.values()];
    const clear = Promise.allSettled(previousWrites)
      .then(() => idbClearTracks())
      .catch((error) => {
        console.warn("Client library clear failed", error);
      });
    this.clearInFlight = clear;
    try {
      await clear;
    } finally {
      if (this.clearInFlight === clear) this.clearInFlight = null;
    }
    return this.list();
  }
}

export const clientLibrary = new ClientLibrary();
