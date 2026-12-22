import {
  Archive, ArrowDown, ArrowLeft, ArrowUp, Clapperboard, FileArchive, GripVertical, LoaderCircle, Pencil, Play, Plus, Search, Shuffle, Trash2, X,
} from "lucide-react";
import {memo, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties} from "react";
import {useVirtualRows} from "../hooks/useVirtualRows";
import {accentCss, useAccent} from "../lib/accent";
import {playlistCoverUrls} from "../lib/coverUtils";
import {plural} from "../lib/errors";
import {formatTime, formatTotalDuration} from "../lib/format";
import {toast} from "../lib/toast";
import {useTrackActions} from "../lib/trackActions";
import type {Playlist, Track} from "../types";
import {CustomSelect} from "./CustomSelect";
import {PlaylistCover} from "./PlaylistCover";
import {PlaylistEditor} from "./PlaylistEditor";
import {TrackCover} from "./TrackCover";

/** Must match the height of .pl-row. */
const ROW_HEIGHT = 42;

/** Moves `fromId` so it takes the position `toId` currently has. */
export function moveTrackId(ids: string[], fromId: string, toId: string): string[] {
  const from = ids.indexOf(fromId);
  const to = ids.indexOf(toId);
  if (from < 0 || to < 0 || from === to) return ids;
  const next = [...ids];
  next.splice(from, 1);
  next.splice(to, 0, fromId);
  return next;
}

export const toggleTrackMembership = (trackIds: string[], trackId: string) =>
  trackIds.includes(trackId) ? trackIds.filter((id) => id !== trackId) : [...trackIds, trackId];

export type PlaylistSort = "order" | "title" | "artist" | "album" | "duration";
export type PlaylistSortDirection = "asc" | "desc";

export function filterPlaylistTracks(trackIds: string[], tracksById: Map<string, Track>, query: string) {
  const normalized = query.trim().toLocaleLowerCase();
  return trackIds.flatMap((id, index) => {
    const track = tracksById.get(id);
    return track ? [{track, index}] : [];
  }).filter(({track}) =>
    !normalized
    || track.title.toLocaleLowerCase().includes(normalized)
    || track.artist.toLocaleLowerCase().includes(normalized)
    || track.album.toLocaleLowerCase().includes(normalized),
  );
}

export function sortPlaylistTracks(
  rows: ReturnType<typeof filterPlaylistTracks>,
  sort: PlaylistSort,
  direction: PlaylistSortDirection,
) {
  return [...rows].sort((a, b) => {
    if (sort === "order") return a.index - b.index;
    const aValue = sort === "duration" ? a.track.duration : a.track[sort].trim();
    const bValue = sort === "duration" ? b.track.duration : b.track[sort].trim();
    const aMissing = typeof aValue === "string" ? !aValue : !Number.isFinite(aValue);
    const bMissing = typeof bValue === "string" ? !bValue : !Number.isFinite(bValue);
    if (aMissing !== bMissing) return aMissing ? 1 : -1;
    const result = typeof aValue === "number" && typeof bValue === "number"
      ? aValue - bValue
      : String(aValue).localeCompare(String(bValue), undefined, {numeric: true, sensitivity: "base"});
    return result === 0 ? a.index - b.index : direction === "asc" ? result : -result;
  }).map(({track}) => track);
}

type Props = {
  playlists: Playlist[];
  tracks: Track[];
  tracksById: Map<string, Track>;
  /** The opened playlist, or null for the overview. */
  openId: string | null;
  onOpen: (id: string | null) => void;
  onCreate: (name: string, trackIds: string[]) => Promise<void>;
  onSave: (id: string, name: string, trackIds: string[]) => Promise<void>;
  /** Change the songs of a playlist, starting from its latest state. */
  onEditTracks: (id: string, change: (trackIds: string[]) => string[]) => void;
  onDelete: (playlist: Playlist) => void;
  /** Play the songs in the given order. */
  onPlay: (playlist: Playlist, ids: string[], options: {startId?: string; shuffle?: boolean}) => void;
  onExport: (playlist: Playlist) => void;
  onExportZip?: (playlist: Playlist) => void;
  onImportZip?: () => void;
  zipStatus: string;
  zipBusy: boolean;
  exporting: boolean;
  /** Increases whenever a new playlist is requested from outside. */
  createRequest: number;
  currentTrackId?: string;
  playing: boolean;
};

/** Three bars animated with CSS only; frozen when audio is paused. */
function Equalizer({playing}: {playing: boolean}) {
  return <span className={`eq ${playing ? "on" : ""}`} aria-label={playing ? "Playing" : "Paused"}><i /><i /><i /></span>;
}

const PlaylistRow = memo(function PlaylistRow({playlist, byId, duration, onOpen, onPlay}: {
  playlist: Playlist;
  byId: Map<string, Track>;
  duration: number;
  onOpen: () => void;
  onPlay: (shuffle: boolean) => void;
}) {
  const empty = !playlist.trackIds.length;
  return (
    <div className="pl-index-row">
      <button type="button" className="pl-index-main" onClick={onOpen} aria-label={`Open ${playlist.name}`}>
        <PlaylistCover trackIds={playlist.trackIds} tracksById={byId} size={32} className="pl-index-cover" />
        <strong>{playlist.name}</strong>
        <span className="pl-index-count">{playlist.trackIds.length}</span>
        <span className="pl-index-time">{formatTotalDuration(duration)}</span>
      </button>
      <span className="pl-index-actions">
        <button type="button" className="icon-btn" disabled={empty} onClick={() => onPlay(true)} title="Shuffle" aria-label={`Shuffle ${playlist.name}`}>
          <Shuffle size={13} />
        </button>
        <button type="button" className="icon-btn" disabled={empty} onClick={() => onPlay(false)} title="Play" aria-label={`Play ${playlist.name}`}>
          <Play size={13} fill="currentColor" />
        </button>
      </span>
    </div>
  );
});

type EditorState = {playlist: Playlist | null} | null;

export const PlaylistView = memo(function PlaylistView(props: Props) {
  const {playlists, tracks, tracksById, openId, onOpen, createRequest} = props;
  const [editor, setEditor] = useState<EditorState>(null);
  const handledRequest = useRef(0);
  const open = playlists.find((playlist) => playlist.id === openId);

  useEffect(() => {
    if (createRequest <= handledRequest.current) return;
    handledRequest.current = createRequest;
    setEditor({playlist: null});
  }, [createRequest]);

  return (
    <div className="utility-view playlist-view">
      {props.zipStatus ? <p className="playlist-share-status" role="status">{props.zipStatus}</p> : null}
      {open ? (
        <PlaylistDetail {...props} key={open.id} playlist={open} onEdit={() => setEditor({playlist: open})} />
      ) : (
        <>
          <div className="pl-toolbar">
            <div className="pl-toolbar-title">
              <h1>Playlists</h1>
              <span className="pl-toolbar-count">{plural(playlists.length, "playlist")}</span>
            </div>
            <div className="playlist-heading-actions">
              {props.onImportZip ? (
                <button type="button" className="secondary-button" disabled={props.zipBusy} onClick={props.onImportZip}>
                  {props.zipBusy ? <LoaderCircle className="spin" size={14} /> : <FileArchive size={14} />}Import zip…
                </button>
              ) : null}
              <button type="button" className="secondary-button" onClick={() => setEditor({playlist: null})}><Plus size={14} />Create playlist</button>
            </div>
          </div>
          <div className="pl-table custom-scroll">
            {playlists.length ? (
              <div className="pl-index-columns" aria-hidden="true"><span /><span>Name</span><span>Songs</span><span>Length</span><span /></div>
            ) : (
              <div className="playlist-empty">
                <Plus size={30} strokeWidth={1.4} />
                <strong>No playlists</strong>
                <span>The first song marked with a heart also starts a Favorites playlist.</span>
              </div>
            )}
            {playlists.map((playlist) => (
              <PlaylistRow
                key={playlist.id}
                playlist={playlist}
                byId={tracksById}
                duration={playlist.trackIds.reduce((sum, id) => sum + (tracksById.get(id)?.duration ?? 0), 0)}
                onOpen={() => onOpen(playlist.id)}
                onPlay={(shuffle) => props.onPlay(playlist, playlist.trackIds, {shuffle})}
              />
            ))}
          </div>
        </>
      )}
      {editor ? (
        <PlaylistEditor
          playlist={editor.playlist}
          tracks={tracks}
          tracksById={tracksById}
          onClose={() => setEditor(null)}
          onSave={(name, ids) => (editor.playlist ? props.onSave(editor.playlist.id, name, ids) : props.onCreate(name, ids))}
        />
      ) : null}
    </div>
  );
});

function PlaylistDetail(props: Props & {playlist: Playlist; onEdit: () => void}) {
  const {playlist, tracksById, currentTrackId, playing, onEditTracks, onPlay} = props;
  const actions = useTrackActions();
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<PlaylistSort>("order");
  const [direction, setDirection] = useState<PlaylistSortDirection>("asc");
  const [dragId, setDragId] = useState<string | null>(null);
  const [dropId, setDropId] = useState<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const deferredQuery = useDeferredValue(query.trim());
  const rows = useMemo(
    () => sortPlaylistTracks(filterPlaylistTracks(playlist.trackIds, tracksById, deferredQuery), sort, direction),
    [deferredQuery, direction, playlist.trackIds, sort, tracksById],
  );
  const {start, end, before, after} = useVirtualRows(scroller, list, rows.length, ROW_HEIGHT);
  const cover = useMemo(() => playlistCoverUrls(playlist.trackIds, tracksById)[0], [playlist.trackIds, tracksById]);
  const accent = useAccent(cover, playlist.id);
  const duration = playlist.trackIds.reduce((sum, id) => sum + (tracksById.get(id)?.duration ?? 0), 0);
  const empty = !playlist.trackIds.length;
  // Dragging is only meaningful while the list shows the playlist's own order.
  const canReorder = sort === "order" && !deferredQuery;
  const play = (options: {startId?: string; shuffle?: boolean}) => onPlay(playlist, rows.map((track) => track.id), options);

  const remove = (track: Track) => {
    const index = playlist.trackIds.indexOf(track.id);
    onEditTracks(playlist.id, (ids) => ids.filter((id) => id !== track.id));
    toast.info(`Removed “${track.title}” from “${playlist.name}”.`, {
      actionLabel: "Undo",
      onAction: () => onEditTracks(playlist.id, (ids) =>
        ids.includes(track.id) ? ids : [...ids.slice(0, index), track.id, ...ids.slice(index)]),
    });
  };

  return (
    <div ref={scroller} className="playlist-detail-view custom-scroll" style={{"--accent": accentCss(accent)} as CSSProperties}>
      <header className="pl-hero">
        <button type="button" className="pl-back" onClick={() => props.onOpen(null)} title="All playlists" aria-label="Back to all playlists">
          <ArrowLeft size={16} />
        </button>
        <PlaylistCover trackIds={playlist.trackIds} tracksById={tracksById} size={60} className="pl-hero-cover" />
        <div className="pl-hero-copy">
          <h2>{playlist.name}</h2>
          <p>{plural(playlist.trackIds.length, "song")} · {formatTotalDuration(duration)}</p>
        </div>
        <div className="pl-hero-actions">
          <button type="button" className="pl-play" disabled={!rows.length} onClick={() => play({shuffle: false})}>
            <Play size={14} fill="currentColor" />Play
          </button>
          <button type="button" className="pl-ghost" disabled={!rows.length} onClick={() => play({shuffle: true})}>
            <Shuffle size={14} />Shuffle
          </button>
          <span className="pl-hero-tools">
            {props.onExportZip ? (
              <button type="button" className="icon-btn" disabled={empty || props.zipBusy} onClick={() => props.onExportZip?.(playlist)} title="Export as zip" aria-label={`Export ${playlist.name} as zip`}>
                {props.zipBusy ? <LoaderCircle className="spin" size={15} /> : <Archive size={15} />}
              </button>
            ) : null}
            <button type="button" className="icon-btn" disabled={empty || props.exporting} onClick={() => props.onExport(playlist)} title="Export as video" aria-label={`Export ${playlist.name} as video`}>
              <Clapperboard size={15} />
            </button>
            <button type="button" className="icon-btn" onClick={props.onEdit} title="Edit" aria-label={`Edit ${playlist.name}`}><Pencil size={15} /></button>
            <button type="button" className="icon-btn danger" onClick={() => props.onDelete(playlist)} title="Delete…" aria-label={`Delete ${playlist.name}`}><Trash2 size={15} /></button>
          </span>
        </div>
      </header>
      <div className="playlist-detail-controls pl-sticky">
        <label className="library-search-v2 playlist-search-v2">
          <Search size={15} aria-hidden="true" />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search this playlist" aria-label="Search this playlist" />
          {query ? <button type="button" onClick={() => setQuery("")} aria-label="Clear playlist search"><X size={15} /></button> : null}
        </label>
        <CustomSelect
          className="library-sort-select playlist-sort-select"
          ariaLabel="Sort playlist songs"
          value={sort}
          onChange={(value) => {
            setSort(value as PlaylistSort);
            setDirection("asc");
          }}
          options={[
            {value: "order", label: "Playlist order"},
            {value: "title", label: "Title"},
            {value: "artist", label: "Artist"},
            {value: "album", label: "Album"},
            {value: "duration", label: "Length"},
          ]}
        />
        {sort !== "order" ? (
          <button
            type="button"
            className="sort-direction"
            onClick={() => setDirection((current) => (current === "asc" ? "desc" : "asc"))}
            title={direction === "asc" ? "Ascending" : "Descending"}
            aria-label={direction === "asc" ? "Sort descending" : "Sort ascending"}
          >
            {direction === "asc" ? <ArrowUp size={15} /> : <ArrowDown size={15} />}
          </button>
        ) : null}
        {deferredQuery ? <span className="playlist-result-count" aria-live="polite">{rows.length} of {plural(playlist.trackIds.length, "song")}</span> : null}
      </div>
      <div className="pl-columns" aria-hidden="true">
        <span>#</span><span>Title</span><span className="pl-artist">Artist</span><span className="song-album">Album</span><span>Length</span><span />
      </div>
      <div ref={list} className="pl-list" style={{paddingTop: before, paddingBottom: after}}>
        {rows.slice(start, end).map((track, offset) => {
          const {id} = track;
          const isCurrent = id === currentTrackId;
          return (
            <div
              key={id}
              className={`pl-row ${isCurrent ? "current" : ""} ${dropId === id && dragId !== id ? "drop-target" : ""} ${dragId === id ? "dragging" : ""}`}
              draggable={canReorder}
              onDragStart={(event) => {
                setDragId(id);
                event.dataTransfer.effectAllowed = "move";
                event.dataTransfer.setData("text/plain", id);
              }}
              onDragOver={(event) => {
                if (!dragId) return;
                event.preventDefault();
                setDropId(id);
              }}
              onDrop={(event) => {
                event.preventDefault();
                if (dragId && dragId !== id) onEditTracks(playlist.id, (ids) => moveTrackId(ids, dragId, id));
              }}
              onDragEnd={() => {
                setDragId(null);
                setDropId(null);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                actions?.openTrackMenu([id], event, {play: () => play({startId: id})});
              }}
            >
              <button
                type="button"
                className="pl-row-main"
                onClick={() => play({startId: id})}
                aria-label={`Play ${track.title} by ${track.artist}`}
                aria-current={isCurrent || undefined}
              >
                <span className="pl-index">
                  {isCurrent ? <Equalizer playing={playing} /> : (
                    <>
                      <span className="pl-num">{start + offset + 1}</span>
                      <Play className="pl-hover-play" size={13} fill="currentColor" />
                    </>
                  )}
                </span>
                <span className="pl-song"><TrackCover track={track} /><strong>{track.title}</strong></span>
                <span className="pl-artist">{track.artist}</span>
                <span className="song-album">{track.album || "Unknown album"}</span>
                <time>{formatTime(track.duration)}</time>
              </button>
              <span className="pl-row-tools">
                {canReorder ? <GripVertical size={14} className="pl-grip" aria-hidden="true" /> : null}
                <button type="button" className="pl-remove" title="Remove from playlist" aria-label={`Remove ${track.title} from ${playlist.name}`} onClick={() => remove(track)}>
                  <X size={14} />
                </button>
              </span>
            </div>
          );
        })}
      </div>
      {!rows.length ? (
        <p className="empty-library playlist-filter-empty">
          {empty
            ? "This playlist is empty. Songs are added with Edit, or from the library through the playlist button or the context menu."
            : deferredQuery ? "No song in this playlist matches the search." : "The songs of this playlist are not in the library."}
        </p>
      ) : null}
    </div>
  );
}
