import {Check, GripVertical, LoaderCircle, Plus, Search, X} from "lucide-react";
import {useDeferredValue, useMemo, useState} from "react";
import {errorText, plural} from "../lib/errors";
import {formatTime} from "../lib/format";
import type {Playlist, Track} from "../types";
import {Dialog} from "./Dialog";
import {TrackCover} from "./TrackCover";
import {moveTrackId} from "./PlaylistView";

type Props = {
  /** Null creates a new playlist. */
  playlist: Playlist | null;
  tracks: Track[];
  tracksById: Map<string, Track>;
  onClose: () => void;
  onSave: (name: string, trackIds: string[]) => Promise<void>;
};

const sameOrder = (a: string[], b: string[]) => a.length === b.length && a.every((id, index) => id === b[index]);

function SongLabel({track}: {track: Track}) {
  return (
    <>
      <TrackCover track={track} />
      <span className="track-copy"><strong>{track.title}</strong><small>{track.artist}</small></span>
      <time className="playlist-edit-duration">{formatTime(track.duration)}</time>
    </>
  );
}

/** Choose and order the songs of a playlist. Unsaved changes are never dropped silently. */
export function PlaylistEditor({playlist, tracks, tracksById, onClose, onSave}: Props) {
  const [name, setName] = useState(playlist?.name ?? "New playlist");
  const [initialIds] = useState(playlist?.trackIds ?? []);
  const [ids, setIds] = useState(initialIds);
  const [query, setQuery] = useState("");
  const [dragId, setDragId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [error, setError] = useState("");
  const search = useDeferredValue(query.trim().toLowerCase());
  const changed = !sameOrder(ids, initialIds) || name.trim() !== (playlist?.name ?? "New playlist");

  const matches = useMemo(() => new Set(tracks
    .filter((track) => !search || `${track.title}\n${track.artist}\n${track.album}`.toLowerCase().includes(search))
    .map((track) => track.id)), [search, tracks]);
  const included = useMemo(() => new Set(ids), [ids]);
  const available = tracks.filter((track) => !included.has(track.id) && matches.has(track.id));
  const chosen = search ? ids.filter((id) => matches.has(id)) : ids;

  const close = () => (changed ? setDiscarding(true) : onClose());
  const save = async () => {
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      await onSave(name.trim(), ids);
      onClose();
    } catch (cause) {
      setError(errorText(cause));
      setSaving(false);
    }
  };

  return (
    <Dialog
      title={playlist ? "Edit playlist" : "Create playlist"}
      className="playlist-edit-dialog"
      onClose={close}
      onSubmit={() => void save()}
    >
      <div className="playlist-edit-top">
        <label className="playlist-edit-name">
          Name
          <input value={name} maxLength={200} data-autofocus onFocus={(event) => event.target.select()} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="library-search-v2">
          <Search size={15} aria-hidden="true" />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") event.preventDefault();
            }}
            placeholder="Search songs"
            aria-label="Search songs"
          />
          {query ? <button type="button" onClick={() => setQuery("")} aria-label="Clear search"><X size={15} /></button> : null}
        </label>
      </div>
      <div className="playlist-edit-columns">
        <div className="playlist-edit-col">
          <div className="section-label">
            <span>Library</span>
            {search && available.length ? (
              <button type="button" className="text-button" onClick={() => setIds([...ids, ...available.map((track) => track.id)])}>
                Add all {available.length}
              </button>
            ) : null}
          </div>
          <div className="playlist-edit-list custom-scroll">
            {available.map((track) => (
              <button type="button" key={track.id} className="playlist-edit-item" onClick={() => setIds([...ids, track.id])} aria-label={`Add ${track.title}`}>
                <Plus size={13} className="drag-handle" />
                <SongLabel track={track} />
              </button>
            ))}
            {!available.length ? <p className="empty-library">{search ? "No other song matches the search." : "Every song is in this playlist."}</p> : null}
          </div>
        </div>
        <div className="playlist-edit-col">
          <div className="section-label"><span>In this playlist ({ids.length})</span></div>
          <div className="playlist-edit-list custom-scroll">
            {chosen.map((id) => {
              const track = tracksById.get(id);
              return (
                <div
                  key={id}
                  className={`playlist-edit-item ${track ? "" : "missing"} ${dragId === id ? "dragging" : ""}`}
                  draggable={!search}
                  onDragStart={(event) => {
                    setDragId(id);
                    event.dataTransfer.effectAllowed = "move";
                    event.dataTransfer.setData("text/plain", id);
                  }}
                  onDragEnd={() => setDragId(null)}
                  onDragOver={(event) => {
                    if (dragId) event.preventDefault();
                  }}
                  onDrop={(event) => {
                    event.preventDefault();
                    if (dragId) setIds(moveTrackId(ids, dragId, id));
                  }}
                >
                  <GripVertical size={13} className="drag-handle" aria-hidden="true" />
                  {track ? <SongLabel track={track} /> : <span className="track-copy"><strong>Not in the library</strong></span>}
                  <button type="button" className="icon-btn" onClick={() => setIds(ids.filter((other) => other !== id))} aria-label={`Remove ${track?.title ?? "missing song"}`}>
                    <X size={14} />
                  </button>
                </div>
              );
            })}
            {!chosen.length ? <p className="empty-library">{ids.length ? "No song in this playlist matches the search." : "Songs are added by clicking them in the library list."}</p> : null}
          </div>
        </div>
      </div>
      {error ? <p className="cover-error" role="alert">{error}</p> : null}
      {discarding ? (
        <div className="confirm-actions" role="alert">
          <span className="discard-note">The changes are not saved.</span>
          <button type="button" className="confirm-cancel" onClick={() => setDiscarding(false)}>Continue editing</button>
          <button type="button" className="confirm-ok danger" onClick={onClose}>Discard changes</button>
        </div>
      ) : (
        <div className="confirm-actions">
          <button type="button" className="confirm-cancel" onClick={close}>Cancel</button>
          <button type="submit" className="confirm-ok" disabled={saving || !name.trim()}>
            {saving ? <LoaderCircle className="spin" size={14} /> : <Check size={14} />}{playlist ? "Save" : "Create"}
          </button>
        </div>
      )}
    </Dialog>
  );
}
