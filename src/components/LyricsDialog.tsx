import {FileUp, LoaderCircle, RotateCcw, Search} from "lucide-react";
import {useEffect, useRef, useState} from "react";
import type {LyricsApi} from "../hooks/useLyrics";
import {errorText} from "../lib/errors";
import {formatTime} from "../lib/format";
import {parseLyricsText, type Lyrics, type LyricsCandidate} from "../lib/lyrics";
import {candidateLyrics, newRecord, searchLyrics} from "../lib/lyricsService";
import type {Track} from "../types";
import {Dialog} from "./Dialog";

const describe = (lyrics: Lyrics) => {
  if (lyrics.instrumental) return "Instrumental";
  const extra = [
    lyrics.lines.some((line) => line.translation) ? "translation" : "",
    lyrics.lines.some((line) => line.romanized) ? "pronunciation" : "",
  ].filter(Boolean);
  const timing = !lyrics.synced ? "Text only" : lyrics.lines.some((line) => line.words) ? "Timed by word" : "Timed by line";
  return [timing, ...extra].join(" · ");
};

/** The same text is often listed under several albums. */
const distinct = (items: LyricsCandidate[]) => {
  const seen = new Set<string>();
  return items.filter((item) => {
    if (!item.lyrics) return true;
    const key = item.lyrics.lines.slice(0, 12).map((line) => `${line.text}@${line.start.toFixed(0)}`).join("|") + describe(item.lyrics);
    return !seen.has(key) && Boolean(seen.add(key));
  });
};

/** Search results for one song, with a preview of the text before it is saved. */
export function LyricsDialog({track, lyrics, onClose}: {track: Track; lyrics: LyricsApi; onClose: () => void}) {
  const initial = [track.title, track.artist === "Unknown artist" ? "" : track.artist].filter(Boolean).join(" ");
  const [query, setQuery] = useState(initial);
  const [found, setFound] = useState<LyricsCandidate[] | null>(null);
  const [chosen, setChosen] = useState<{key: string; lyrics: Lyrics | null} | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const token = useRef(0);
  const file = useRef<HTMLInputElement>(null);

  const search = async (text: string) => {
    const mine = ++token.current;
    setBusy(true);
    setError("");
    setChosen(null);
    try {
      const {candidates} = await searchLyrics(track, text.trim() === initial ? undefined : text.trim());
      if (mine === token.current) setFound(distinct(candidates).slice(0, 30));
    } catch (cause) {
      if (mine !== token.current) return;
      setFound([]);
      setError(errorText(cause));
    } finally {
      if (mine === token.current) setBusy(false);
    }
  };

  useEffect(() => {
    void search(initial);
    // Searches once when the window opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const choose = async (candidate: LyricsCandidate) => {
    setError("");
    setChosen({key: candidate.key, lyrics: candidate.lyrics ?? null});
    if (candidate.lyrics) return;
    try {
      const text = await candidateLyrics(candidate);
      setChosen((current) => (current?.key === candidate.key ? {key: candidate.key, lyrics: text} : current));
      if (!text) setError("This entry has no lyrics.");
    } catch (cause) {
      setError(errorText(cause));
    }
  };

  const importFile = async (picked?: File) => {
    if (!picked) return;
    setError("");
    const bytes = new Uint8Array(await picked.arrayBuffer());
    const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "utf-8";
    const text = parseLyricsText(new TextDecoder(encoding).decode(bytes), "Imported");
    if (text) setChosen({key: "file", lyrics: text});
    else setError("The file contains no lyrics.");
    if (file.current) file.current.value = "";
  };

  const save = (text: Lyrics | null) => {
    void lyrics.save(newRecord(track, text, true));
    onClose();
  };

  const preview = chosen?.lyrics;
  return (
    <Dialog title="Lyrics" className="lyrics-dialog" onClose={onClose} onSubmit={() => (preview ? save(preview) : void search(query))}>
      <div className="cover-search">
        <Search size={14} aria-hidden="true" />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            void search(query);
          }}
          placeholder="Song title and artist"
          aria-label="Search for lyrics"
          data-autofocus
        />
        <button type="button" className="secondary-button" disabled={busy || !query.trim()} onClick={() => void search(query)}>Search</button>
      </div>
      <div className="lyrics-choice">
        <div className="lyrics-results custom-scroll" aria-busy={busy}>
          {busy ? <div className="lyrics-dialog-empty"><LoaderCircle className="spin" size={20} /></div>
            : found?.length ? found.map((item) => (
              <button type="button" key={item.key} className={chosen?.key === item.key ? "on" : ""} aria-pressed={chosen?.key === item.key} onClick={() => void choose(item)}>
                <strong>{item.title}</strong>
                <small>{item.artist}</small>
                <small className="mono">{item.source}{item.duration ? ` · ${formatTime(item.duration)}` : ""}{item.lyrics ? ` · ${describe(item.lyrics)}` : ""}</small>
              </button>
            )) : <div className="lyrics-dialog-empty">No results</div>}
        </div>
        <div className="lyrics-preview custom-scroll" aria-live="polite">
          {preview ? (
            <>
              <p className="lyrics-preview-kind">{describe(preview)}</p>
              {preview.lines.map((line, index) => <p key={index}>{line.text || "\u00a0"}</p>)}
            </>
          ) : (
            <div className="lyrics-dialog-empty">{chosen && !error ? <LoaderCircle className="spin" size={20} /> : `The song is ${formatTime(track.duration)} long. A result of the same length fits best.`}</div>
          )}
        </div>
      </div>
      {error ? <p className="cover-error" role="alert">{error}</p> : null}
      <div className="cover-dialog-actions">
        <button type="button" className="secondary-button" onClick={() => file.current?.click()} title="LRC or text file"><FileUp size={14} />Open file…</button>
        {lyrics.record?.manual ? (
          <button type="button" className="secondary-button" onClick={() => {
            void lyrics.save(null);
            onClose();
          }}><RotateCcw size={14} />Automatic</button>
        ) : null}
        {lyrics.record?.lyrics ? <button type="button" className="secondary-button" onClick={() => save(null)} title="Shows no lyrics for this song">Remove</button> : null}
        <span className="cover-hint" />
        <button type="button" className="confirm-cancel" onClick={onClose}>Cancel</button>
        <button type="submit" className="confirm-ok" disabled={!preview}>Use lyrics</button>
      </div>
      <input ref={file} type="file" hidden accept=".lrc,.txt,text/plain" onChange={(event) => void importFile(event.target.files?.[0])} />
    </Dialog>
  );
}
