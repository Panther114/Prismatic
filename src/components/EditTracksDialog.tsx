import {LoaderCircle} from "lucide-react";
import {useState} from "react";
import {isTauri} from "../api";
import {errorText, plural} from "../lib/errors";
import type {Track, TrackEdit} from "../types";
import {Dialog} from "./Dialog";

type Props = {
  tracks: Track[];
  onClose: () => void;
  onSave: (ids: string[], edit: TrackEdit, writeFiles: boolean) => Promise<void>;
};

const FIELDS = [
  {field: "title", label: "Title", empty: ""},
  {field: "artist", label: "Artist", empty: "Unknown artist"},
  {field: "album", label: "Album", empty: "Unknown album"},
] as const;

/** Value shared by all songs, or null when they differ. */
function common(tracks: Track[], field: (typeof FIELDS)[number]["field"]): string | null {
  return tracks.every((track) => track[field] === tracks[0][field]) ? tracks[0][field] : null;
}

/** Edit title, artist and album. With several songs only the changed fields are applied. */
export function EditTracksDialog({tracks, onClose, onSave}: Props) {
  const fields = tracks.length === 1 ? FIELDS : FIELDS.slice(1);
  const [initial] = useState(() => Object.fromEntries(fields.map(({field, empty}) => {
    const value = common(tracks, field);
    return [field, value === empty ? "" : value];
  })) as Record<string, string | null>);
  const [values, setValues] = useState(initial);
  const [writeFiles, setWriteFiles] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const writable = isTauri && tracks.some((track) => !track.clientOnly);

  const edit: TrackEdit = {};
  for (const {field, empty} of fields) {
    const value = values[field];
    if (value !== null && value.trim() !== (initial[field] ?? null)) edit[field] = value.trim() || empty;
  }
  const valid = tracks.length > 1 || Boolean(values.title?.trim());
  const changed = Object.keys(edit).length > 0;

  const save = async () => {
    if (!valid || saving) return;
    if (!changed && !writeFiles) {
      onClose();
      return;
    }
    setSaving(true);
    try {
      // Writing without a change stores the names shown in Prismatic in the file.
      const full = !changed && tracks.length === 1
        ? {title: tracks[0].title, artist: tracks[0].artist, album: tracks[0].album}
        : edit;
      await onSave(tracks.map((track) => track.id), full, writeFiles);
      onClose();
    } catch (cause) {
      setError(errorText(cause));
      setSaving(false);
    }
  };

  return (
    <Dialog
      title={tracks.length === 1 ? "Edit details" : `Edit ${plural(tracks.length, "song")}`}
      className="rename-dialog"
      onClose={onClose}
      onSubmit={() => void save()}
    >
      {fields.map(({field, label, empty}, index) => (
        <label className="rename-field" key={field}>
          <span>{label}</span>
          <input
            value={values[field] ?? ""}
            placeholder={values[field] === null ? "Multiple values, unchanged" : empty}
            maxLength={300}
            data-autofocus={index === 0 || undefined}
            onFocus={(event) => event.target.select()}
            onChange={(event) => setValues((current) => ({...current, [field]: event.target.value}))}
          />
        </label>
      ))}
      {writable ? (
        <label className="backup-check">
          <input type="checkbox" checked={writeFiles} onChange={(event) => setWriteFiles(event.target.checked)} />
          <span>Also write the tags to the audio {tracks.length === 1 ? "file" : "files"}</span>
        </label>
      ) : null}
      <p className="rename-note">
        {writeFiles
          ? "Other players will show the new names. The sound is not changed."
          : "The names change in Prismatic. The audio files stay as they are."}
      </p>
      {error ? <p className="cover-error" role="alert">{error}</p> : null}
      <div className="confirm-actions">
        <button type="button" className="confirm-cancel" onClick={onClose}>Cancel</button>
        <button type="submit" className="confirm-ok" disabled={saving || !valid}>
          {saving ? <LoaderCircle className="spin" size={14} /> : null}Save
        </button>
      </div>
    </Dialog>
  );
}
