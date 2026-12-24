import type {EnhancerSettings} from "./lib/enhancerSettings";
import type {DetailsLookup} from "./lib/songDetails";

export type Track = {
  id: string;
  sourceId: string;
  fileName: string;
  relativePath: string;
  folder: string;
  mediaUrl: string;
  coverUrl: string;
  title: string;
  artist: string;
  album: string;
  duration: number;
  bitrate: number | null;
  format: string;
  /** Measured quality and loudness (desktop only; null until analyzed). */
  quality?: TrackQuality | null;
  /** Artwork was set in Prismatic (desktop); "Restore original cover" removes it. */
  customCover?: boolean;
  /** Absolute file path on desktop; used for "Show in folder". */
  mediaPath?: string;
  /** Present when the track lives only in the browser (cloud / client mode). */
  clientOnly?: boolean;
  /** The analyzer cannot decode this file. */
  unmeasurable?: boolean;
  /** When the file joined the library (ms since the epoch); 0 or absent when unknown. */
  addedAt?: number;
  /** Opened from outside the library without being copied into it. */
  external?: boolean;
  /** Desktop library only: which details the file lacks. */
  lookup?: DetailsLookup | null;
};

export type QualityGrade = "excellent" | "high" | "good" | "fair" | "low";

/** Measured by the desktop analyzer from the decoded audio, not the container bitrate. */
export type TrackQuality = {
  /** 0–100 integer; 100 means no encoder low-pass was found. */
  score: number;
  grade: QualityGrade;
  /** Encoder low-pass frequency in Hz; 0 when the audio is full-band. */
  cutoffHz: number;
  /** Integrated loudness, LUFS. */
  loudness: number;
  peakDb: number;
  /** Share of the perceived loudness in 30 third-octave bands from 25 Hz to 20 kHz. */
  bands?: number[];
};

/** Fields to change; absent fields keep their value. */
export type TrackEdit = {title?: string; artist?: string; album?: string};

export type WatchFolder = {
  id: string;
  path: string;
  label: string;
  enabled: boolean;
};

export type ResolutionPreset = "720p" | "1080p" | "4k" | "square" | "portrait";
export type RenderSettings = {
  resolution: ResolutionPreset;
  width: number;
  height: number;
  audioBitrate: 128 | 192 | 256 | 320;
};

export type RenderJob = {
  id: string;
  title: string;
  settings: RenderSettings;
  status: "rendering" | "complete" | "failed" | "cancelled";
  stage: string;
  /** 0–100 */
  progress: number;
  /** A file path on desktop, a download link in the browser. */
  output?: {fileName: string; path?: string; url?: string};
};

/** play = Now Playing; sound = enhancer; studio = video export */
export type LyricsPrefs = {
  /** Look lyrics up on the internet when a song starts. */
  auto: boolean;
  /** Show them on the Now Playing page. */
  shown: boolean;
  translation: boolean;
  romanized: boolean;
};

export type View = "library" | "playlists" | "play" | "sound" | "studio" | "settings";
export type LibraryMode = "songs" | "albums" | "artists";
/** Fields exposed by the library table's sortable column headers. */
export type LibrarySort = "title" | "artist" | "album" | "quality" | "duration";

export type Playlist = {
  id: string;
  name: string;
  trackIds: string[];
  /** The built-in favorites list, whatever it is called. */
  kind?: "favorites" | "regular";
  createdAt: string;
  updatedAt: string;
};

export type RepeatMode = "off" | "all" | "one";

export type PlayerPrefs = {
  schemaVersion?: 2 | 3 | 4;
  shuffle: boolean;
  repeat: RepeatMode;
  /** Slider position 0–1; before schema 4 this was the amplitude. */
  volume: number;
  muted: boolean;
  /** 0.5–2; pitch is preserved. */
  playbackRate?: number;
  visualizerQuality?: "low" | "high";
  /** "position" restores the track and the time within it after a restart. */
  resumeBehavior?: "track" | "position";
  libraryMode?: LibraryMode;
  librarySort?: LibrarySort;
  compactPlayer?: boolean;
  librarySortDirection?: "asc" | "desc";
  enhancer?: EnhancerSettings;
  lyrics?: LyricsPrefs;
  /** Look missing song details up on the internet. */
  autoDetails?: boolean;
};

export type QueueSource =
  | {kind: "library"}
  /** A fixed list: an artist, an album, a search result or a selection. */
  | {kind: "list"; name: string}
  | {kind: "playlist"; playlistId: string; name: string};
