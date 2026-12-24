import {
  Album, ArrowDown, ArrowLeft, ArrowUp, Clock3, Heart, ListEnd, ListPlus, ListStart, LoaderCircle, Music2, PencilLine, Plus, Search, Trash2,
  UserRound, X,
} from "lucide-react";
import {memo, useDeferredValue, useEffect, useMemo, useRef, useState, type MouseEvent} from "react";
import {isTauri} from "../api";
import {useEvent} from "../hooks/useEvent";
import {useVirtualRows} from "../hooks/useVirtualRows";
import {artistKey, groupByArtist} from "../lib/artists";
import {isRealCover} from "../lib/coverUtils";
import {plural} from "../lib/errors";
import {formatTime, formatTotalDuration} from "../lib/format";
import {qualityDescription, qualityScore} from "../lib/quality";
import {useTrackActions} from "../lib/trackActions";
import type {LibraryMode, LibrarySort, QueueSource, Track} from "../types";
import {CoverImage} from "./CoverImage";
import {CustomSelect} from "./CustomSelect";
import {TrackCover} from "./TrackCover";

/** Must match the height of .song-row. */
const ROW_HEIGHT = 42;

/** An opened artist or album. */
export type Collection = {kind: "album" | "artist"; name: string};

type Props = {
  tracks: Track[];
  selectedId: string;
  loading: boolean;
  importing: boolean;
  query: string;
  mode: LibraryMode;
  sort: LibrarySort;
  direction: LibrarySortDirection;
  collection: Collection | null;
  favoriteIds: Set<string>;
  /** Most recently played first. */
  recentIds: string[];
  onQuery: (value: string) => void;
  onMode: (mode: LibraryMode) => void;
  onSort: (sort: LibrarySort, direction: LibrarySortDirection) => void;
  onCollection: (collection: Collection | null) => void;
  /** Play the shown list, starting with one of its songs. */
  onPlay: (ids: string[], startId: string, source: QueueSource) => void;
  onImportFiles: () => void;
  onImportFolder: () => void;
  onToggleFavorite: (ids: string[]) => void;
  onPlayNext: (ids: string[]) => void;
  onAddToQueue: (ids: string[]) => void;
  onRemove: (ids: string[]) => void;
};

export type LibraryFilter = "all" | "favorites" | "recent";

/** Tracks in `order` that exist in `tracks`, keeping the order given. */
export function orderByIds(tracks: Track[], order: string[]): Track[] {
  const byId = new Map(tracks.map((track) => [track.id, track]));
  return order.flatMap((id) => {
    const track = byId.get(id);
    return track ? [track] : [];
  });
}

/** Inclusive id range between two rows, in list order (for shift-click selection). */
export function selectRange(tracks: Track[], fromId: string, toId: string): string[] {
  const from = tracks.findIndex((track) => track.id === fromId);
  const to = tracks.findIndex((track) => track.id === toId);
  if (from < 0 || to < 0) return to < 0 ? [] : [toId];
  const [start, end] = from <= to ? [from, to] : [to, from];
  return tracks.slice(start, end + 1).map((track) => track.id);
}

export type LibrarySortDirection = "asc" | "desc";

/** Measured quality as a coloured 0–100 score; the hover text explains it. */
export function QualityBadge({track, measuring}: {track: Track; measuring: boolean}) {
  const quality = track.quality;
  if (!quality) {
    if (track.unmeasurable) {
      return <span className="song-quality" title="The quality of this file could not be measured.">—</span>;
    }
    return measuring
      ? <span className="song-quality pending" title="Measuring audio quality…">···</span>
      : <span className="song-quality" title="Quality is measured in the desktop app.">—</span>;
  }
  return (
    <span className={`song-quality grade-${quality.grade}`} title={qualityDescription(quality)}>
      <span className="quality-pill">{quality.score}</span>
    </span>
  );
}

type SortValue = string | number | null;

function sortValue(track: Track, sort: LibrarySort): SortValue {
  if (sort === "duration") return Number.isFinite(track.duration) ? track.duration : null;
  if (sort === "quality") return qualityScore(track);
  const value = track[sort];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Sort tracks without mutating the source array; missing values stay last. */
export function sortTracks(
  tracks: Track[],
  sort: LibrarySort,
  direction: LibrarySortDirection = "asc",
) {
  return tracks
    .map((track, index) => ({track, index}))
    .sort((a, b) => {
      const av = sortValue(a.track, sort);
      const bv = sortValue(b.track, sort);
      const aMissing = av == null;
      const bMissing = bv == null;
      // Keep unknown metadata at the bottom in either direction.
      if (aMissing !== bMissing) return aMissing ? 1 : -1;
      if (aMissing && bMissing) return a.index - b.index;
      let result = 0;
      if (typeof av === "number" && typeof bv === "number") {
        result = av - bv;
      } else {
        result = String(av).localeCompare(String(bv), undefined, {numeric: true, sensitivity: "base"});
      }
      if (result === 0) return a.index - b.index;
      return direction === "asc" ? result : -result;
    })
    .map(({track}) => track);
}


type SortProps = {sort: LibrarySort; direction: LibrarySortDirection; onSort: Props["onSort"]};

const COLUMNS: Array<{field: LibrarySort; label: string; className: string}> = [
  {field: "title", label: "Title", className: ""},
  {field: "artist", label: "Artist", className: "song-column-artist"},
  {field: "album", label: "Album", className: "song-column-album"},
  {field: "quality", label: "Quality", className: "song-column-quality"},
  {field: "duration", label: "Length", className: "song-column-length"},
];

function TrackColumnHeader({sort, direction, onSort}: SortProps) {
  return (
    <div className="song-column-header" role="row">
      <div className="song-column-grid">
        <span aria-hidden="true" />
        {COLUMNS.map(({field, label, className}) => {
          const active = sort === field;
          const Icon = direction === "asc" ? ArrowUp : ArrowDown;
          return (
            <div
              key={field}
              className={`song-column ${className}`}
              role="columnheader"
              aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : "none"}
            >
              <button
                type="button"
                className={`song-column-button ${active ? "active" : ""}`}
                onClick={() => onSort(field, active && direction === "asc" ? "desc" : "asc")}
              >
                <span>{label}</span>
                {active ? <Icon size={12} strokeWidth={2} aria-hidden="true" /> : null}
              </button>
            </div>
          );
        })}
      </div>
      <span aria-hidden="true" />
    </div>
  );
}

type RowProps = {
  track: Track;
  selected: boolean;
  checked: boolean;
  favorite: boolean;
  onActivate: (track: Track, event: MouseEvent<HTMLElement>) => void;
  onContext: (track: Track, event: MouseEvent<HTMLElement>, playlists?: boolean) => void;
  onToggleFavorite: (ids: string[]) => void;
  onRemove: (ids: string[]) => void;
};

const TrackRow = memo(function TrackRow({
  track, selected, checked, favorite, onActivate, onContext, onToggleFavorite, onRemove,
}: RowProps) {
  const favoriteLabel = favorite ? `Remove ${track.title} from favorites` : `Add ${track.title} to favorites`;
  return (
    <article
      className={`song-row ${selected ? "selected" : ""} ${checked ? "checked" : ""}`}
      aria-selected={checked || undefined}
      onContextMenu={(event) => onContext(track, event)}
    >
      <button
        type="button"
        className="song-main"
        onClick={(event) => onActivate(track, event)}
        aria-label={`${track.title} by ${track.artist}`}
      >
        <TrackCover track={track} />
        <span className="song-copy">
          <strong>{track.title}</strong>
          <small>{track.artist}</small>
        </span>
        <span className="song-artist">{track.artist || "Unknown artist"}</span>
        <span className="song-album">{track.album || "Unknown album"}</span>
        <QualityBadge track={track} measuring={isTauri} />
        <time className="song-duration">{formatTime(track.duration)}</time>
      </button>
      <div className="song-row-actions">
        <button
          type="button"
          className={`song-favorite ${favorite ? "on" : ""}`}
          title={favorite ? "Remove from favorites" : "Add to favorites"}
          aria-label={favoriteLabel}
          aria-pressed={favorite}
          onClick={() => onToggleFavorite([track.id])}
        >
          <Heart size={15} fill={favorite ? "currentColor" : "none"} />
        </button>
        <button
          type="button"
          title="Add to playlist"
          aria-label={`Add ${track.title} to a playlist`}
          onClick={(event) => onContext(track, event, true)}
        >
          <ListPlus size={15} />
        </button>
        <button
          type="button"
          className="song-remove"
          title="Remove from library…"
          aria-label={`Remove ${track.title} from library`}
          onClick={() => onRemove([track.id])}
        >
          <Trash2 size={15} />
        </button>
      </div>
    </article>
  );
});

function TrackTable({tracks, selectedId, checkedIds, favoriteIds, sort, direction, onSort, ...actions}: SortProps & {
  tracks: Track[];
  selectedId: string;
  checkedIds: Set<string>;
  favoriteIds: Set<string>;
} & Pick<RowProps, "onActivate" | "onContext" | "onToggleFavorite" | "onRemove">) {
  const scroller = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const {start, end, before, after} = useVirtualRows(scroller, list, tracks.length, ROW_HEIGHT);
  return (
    <div className="song-table">
      <div ref={scroller} className="song-list custom-scroll">
        <TrackColumnHeader sort={sort} direction={direction} onSort={onSort} />
        <div ref={list} style={{paddingTop: before, paddingBottom: after}}>
          {tracks.slice(start, end).map((track) => (
            <TrackRow
              key={track.id}
              track={track}
              selected={selectedId === track.id}
              checked={checkedIds.has(track.id)}
              favorite={favoriteIds.has(track.id)}
              {...actions}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

export type TrackGroup = {key: string; name: string; tracks: Track[]};

export function groupByAlbum(tracks: Track[]): TrackGroup[] {
  const groups = new Map<string, TrackGroup>();
  for (const track of tracks) {
    const name = track.album.trim() || "Unknown album";
    const key = name.toLowerCase();
    const group = groups.get(key);
    if (group) group.tracks.push(track);
    else groups.set(key, {key, name, tracks: [track]});
  }
  return [...groups.values()];
}

const total = (tracks: Track[]) => tracks.reduce((sum, track) => sum + track.duration, 0);

/** Order artist or album tiles by the chosen field; "title" and the group's own field mean its name. */
export function sortGroups(groups: TrackGroup[], kind: Collection["kind"], sort: LibrarySort, direction: LibrarySortDirection) {
  const sign = direction === "asc" ? 1 : -1;
  const compare = (a: string, b: string) => a.localeCompare(b, undefined, {numeric: true, sensitivity: "base"});
  const quality = (group: TrackGroup) => {
    const scores = group.tracks.flatMap((track) => qualityScore(track) ?? []);
    return scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null;
  };
  const value = (group: TrackGroup): string | number | null => {
    if (sort === "duration") return total(group.tracks);
    if (sort === "quality") return quality(group);
    if (sort !== "title" && sort !== kind) return group.tracks[0][sort];
    return group.name;
  };
  return groups
    .map((group) => ({group, value: value(group), unknown: group.name.startsWith("Unknown ")}))
    .sort((a, b) => {
      if (a.unknown !== b.unknown) return a.unknown ? 1 : -1;
      if ((a.value === null) !== (b.value === null)) return a.value === null ? 1 : -1;
      const result = typeof a.value === "number" && typeof b.value === "number"
        ? a.value - b.value
        : compare(String(a.value), String(b.value));
      return result * sign || compare(a.group.name, b.group.name);
    })
    .map(({group}) => group);
}

const matches = (track: Track, query: string) =>
  [track.title, track.artist, track.album].some((text) => text.toLowerCase().includes(query));

const EMPTY_TEXT: Record<LibraryFilter, {title: string; text: string}> = {
  all: {title: "No matches", text: "No title, artist or album contains this text."},
  favorites: {title: "No favorites", text: "Songs marked with a heart are listed here."},
  recent: {title: "No recent songs", text: "Played songs are listed here, the latest first."},
};

const EMPTY_LIBRARY = {
  title: "The library is empty",
  text: "Audio files can be dropped anywhere in this window or added as files or folders. Prismatic copies them, so the originals stay untouched.",
};

export const LibraryView = memo(function LibraryView(props: Props) {
  const {tracks, mode, sort, direction, collection, favoriteIds, recentIds, onPlay} = props;
  const actions = useTrackActions();
  const [filter, setFilter] = useState<LibraryFilter>("all");
  const [collectionQuery, setCollectionQuery] = useState("");
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const anchor = useRef<string | null>(null);
  const query = useDeferredValue((collection ? collectionQuery : props.query).trim().toLowerCase());
  const collectionId = collection ? `${collection.kind}:${collection.name}` : "";

  useEffect(() => {
    setCollectionQuery("");
    setChecked(new Set());
    anchor.current = null;
  }, [collectionId]);

  /** Songs of the opened artist or album, or of the chosen filter. */
  const base = useMemo(() => {
    if (collection?.kind === "album") {
      return groupByAlbum(tracks).find((group) => group.key === collection.name.toLowerCase())?.tracks ?? [];
    }
    if (collection) return groupByArtist(tracks).find((group) => group.key === artistKey(collection.name))?.tracks ?? [];
    if (filter === "favorites") return tracks.filter((track) => favoriteIds.has(track.id));
    if (filter === "recent") return orderByIds(tracks, recentIds);
    return tracks;
  }, [collection, favoriteIds, filter, recentIds, tracks]);

  const shown = useMemo(() => {
    const found = query ? base.filter((track) => matches(track, query)) : base;
    // "Recent" is ordered by recency, not by column.
    return filter === "recent" && !collection ? found : sortTracks(found, sort, direction);
  }, [base, collection, direction, filter, query, sort]);

  const tiles = !collection && mode !== "songs";
  const groups = useMemo(() => {
    if (!tiles) return [];
    const kind = mode === "albums" ? "album" : "artist";
    return sortGroups(kind === "album" ? groupByAlbum(shown) : groupByArtist(shown), kind, sort, direction);
  }, [direction, mode, shown, sort, tiles]);

  // The selection never contains songs that left the list.
  useEffect(() => {
    setChecked((current) => {
      if (!current.size) return current;
      const visible = new Set(shown.map((track) => track.id));
      const next = new Set([...current].filter((id) => visible.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [shown]);

  const clearSelection = () => {
    setChecked(new Set());
    anchor.current = null;
  };

  const onKey = useEvent((event: KeyboardEvent) => {
    if (document.querySelector('.context-menu, [role="dialog"]')) return;
    const typing = (event.target as HTMLElement | null)?.closest?.("input, textarea");
    if (event.key === "Escape" && !typing) {
      if (checked.size) clearSelection();
      else if (collection) props.onCollection(null);
    } else if (event.key.toLowerCase() === "a" && (event.ctrlKey || event.metaKey) && !typing && !tiles) {
      event.preventDefault();
      setChecked(new Set(shown.map((track) => track.id)));
    }
  });
  useEffect(() => {
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onKey]);

  const play = useEvent((id: string) => {
    let source: QueueSource = {kind: "library"};
    if (collection) source = {kind: "list", name: collection.name};
    else if (query) source = {kind: "list", name: `Search: ${props.query.trim()}`};
    else if (filter !== "all") source = {kind: "list", name: filter === "favorites" ? "Favorites" : "Recently played"};
    onPlay(shown.map((track) => track.id), id, source);
  });

  /** Ctrl toggles a row and Shift selects a range; a plain click plays. */
  const activate = useEvent((track: Track, event: MouseEvent<HTMLElement>) => {
    const toggle = event.ctrlKey || event.metaKey;
    if (event.shiftKey && anchor.current) {
      const range = selectRange(shown, anchor.current, track.id);
      setChecked(new Set(toggle ? [...checked, ...range] : range));
      return;
    }
    anchor.current = track.id;
    if (toggle || event.shiftKey) {
      const next = new Set(checked);
      if (!next.delete(track.id)) next.add(track.id);
      setChecked(next);
      return;
    }
    if (checked.size) setChecked(new Set());
    play(track.id);
  });

  const openMenu = useEvent((track: Track, event: MouseEvent<HTMLElement>, playlists: boolean = false) => {
    event.preventDefault();
    // A row outside the selection stands for itself.
    const ids = checked.has(track.id) ? [...checked] : [track.id];
    if (!checked.has(track.id) && checked.size) setChecked(new Set());
    actions?.openTrackMenu(ids, event, {playlists, play: () => play(track.id)});
  });

  const selection = shown.filter((track) => checked.has(track.id)).map((track) => track.id);
  const empty = tracks.length ? (query ? EMPTY_TEXT.all : EMPTY_TEXT[filter]) : EMPTY_LIBRARY;
  const DirectionIcon = direction === "asc" ? ArrowUp : ArrowDown;
  const count = tiles
    ? plural(groups.length, mode === "albums" ? "album" : "artist")
    : plural(shown.length, "song");

  return (
    <section className="library-v2" aria-labelledby="library-title">
      <header className={`library-toolbar ${collection ? "in-collection" : ""}`}>
        {collection ? (
          <button
            type="button"
            className="pl-back"
            onClick={() => props.onCollection(null)}
            title={`All ${collection.kind}s`}
            aria-label={`Back to all ${collection.kind}s`}
          >
            <ArrowLeft size={16} />
          </button>
        ) : null}
        <div className="library-title-compact">
          <h1 id="library-title" title={collection?.name}>{collection?.name || "Library"}</h1>
          <p>{count}{collection ? ` · ${formatTotalDuration(total(shown))}` : ""}</p>
        </div>
        {!collection ? (
          <>
            <div className="segmented-control" role="group" aria-label="Library view">
              {(["songs", "albums", "artists"] as const).map((item) => (
                <button type="button" key={item} className={mode === item ? "active" : ""} aria-pressed={mode === item} onClick={() => props.onMode(item)}>
                  {item[0].toUpperCase() + item.slice(1)}
                </button>
              ))}
            </div>
            <div className="segmented-control library-filter" role="group" aria-label="Shown songs">
              {(["all", "favorites", "recent"] as const).map((item) => (
                <button type="button" key={item} className={filter === item ? "active" : ""} aria-pressed={filter === item} onClick={() => setFilter(item)}>
                  {item[0].toUpperCase() + item.slice(1)}
                </button>
              ))}
            </div>
          </>
        ) : null}
        <label className="library-search-v2">
          <Search size={15} aria-hidden="true" />
          <input
            value={collection ? collectionQuery : props.query}
            onChange={(event) => (collection ? setCollectionQuery : props.onQuery)(event.target.value)}
            placeholder={collection ? `Search this ${collection.kind}` : "Search the library"}
            aria-label="Search library"
          />
          {(collection ? collectionQuery : props.query) ? (
            <button type="button" onClick={() => (collection ? setCollectionQuery : props.onQuery)("")} aria-label="Clear search"><X size={15} /></button>
          ) : null}
        </label>
        <div className="library-sort">
          <CustomSelect
            className="library-sort-select"
            ariaLabel="Sort library"
            value={sort}
            onChange={(value) => props.onSort(value as LibrarySort, value === sort ? direction : "asc")}
            options={COLUMNS.map(({field, label}) => ({value: field, label}))}
          />
          <button
            type="button"
            className="sort-direction"
            onClick={() => props.onSort(sort, direction === "asc" ? "desc" : "asc")}
            title={direction === "asc" ? "Ascending" : "Descending"}
            aria-label={direction === "asc" ? "Sort descending" : "Sort ascending"}
          >
            <DirectionIcon size={15} />
          </button>
        </div>
        {!collection ? (
          <div className="library-actions">
            <button type="button" className="primary-button" disabled={props.importing} onClick={props.onImportFiles}>
              {props.importing ? <LoaderCircle className="spin" size={14} /> : <Plus size={15} />}{props.importing ? "Importing…" : "Add music"}
            </button>
            <button type="button" className="quiet-button" disabled={props.importing} onClick={props.onImportFolder}>Add folder</button>
          </div>
        ) : null}
      </header>

      {props.loading ? (
        <div className="library-skeleton" aria-label="Loading library">
          {Array.from({length: 8}, (_, index) => <i key={index} />)}
        </div>
      ) : !shown.length ? (
        <div className="library-empty">
          <Music2 size={34} />
          <h2>{empty.title}</h2>
          <p>{empty.text}</p>
          {!tracks.length ? (
            <button type="button" className="primary-button" disabled={props.importing} onClick={props.onImportFiles}><Plus size={16} />Add music</button>
          ) : null}
        </div>
      ) : tiles ? (
        <div className="collection-grid custom-scroll">
          {groups.map((group) => {
            const cover = group.tracks.find((track) => isRealCover(track.coverUrl));
            const artists = mode === "albums" ? [...new Set(group.tracks.map((track) => track.artist))] : [];
            return (
              <button
                type="button"
                className={`collection-tile ${mode}`}
                key={group.key}
                onClick={() => props.onCollection({kind: mode === "albums" ? "album" : "artist", name: group.name})}
              >
                <span className="collection-art">
                  {cover ? <CoverImage src={cover.coverUrl} seed={group.key} loading="lazy" /> : mode === "albums" ? <Album /> : <UserRound />}
                </span>
                <strong title={group.name}>{group.name}</strong>
                {artists.length ? <span className="collection-artist">{artists.length > 1 ? "Several artists" : artists[0]}</span> : null}
                <small>{plural(group.tracks.length, "song")} <Clock3 size={12} /> {formatTotalDuration(total(group.tracks))}</small>
              </button>
            );
          })}
        </div>
      ) : (
        <>
          {selection.length ? (
            <div className="bulk-bar" role="toolbar" aria-label="Selected songs">
              <strong>{selection.length} selected</strong>
              <button type="button" onClick={() => props.onPlayNext(selection)}><ListStart size={14} />Play next</button>
              <button type="button" onClick={() => props.onAddToQueue(selection)}><ListEnd size={14} />Add to queue</button>
              <button type="button" onClick={() => props.onToggleFavorite(selection)}><Heart size={14} />Favorite</button>
              <button type="button" onClick={(event) => actions?.openTrackMenu(selection, event, {playlists: true})}><ListPlus size={14} />Playlist…</button>
              <button type="button" onClick={() => actions?.editDetails(selection)}><PencilLine size={14} />Edit…</button>
              <button type="button" className="danger" onClick={() => props.onRemove(selection)}><Trash2 size={14} />Remove…</button>
              <button type="button" className="bulk-clear" onClick={clearSelection} aria-label="Clear selection"><X size={15} /></button>
            </div>
          ) : null}
          <TrackTable
            key={collectionId || filter}
            tracks={shown}
            selectedId={props.selectedId}
            checkedIds={checked}
            favoriteIds={favoriteIds}
            sort={sort}
            direction={direction}
            onSort={props.onSort}
            onActivate={activate}
            onContext={openMenu}
            onToggleFavorite={props.onToggleFavorite}
            onRemove={props.onRemove}
          />
        </>
      )}
    </section>
  );
});
