import {Languages, LocateFixed, LoaderCircle, Minus, Plus, Search, X} from "lucide-react";
import {memo, useCallback, useEffect, useMemo, useRef, useState} from "react";
import type {LyricsApi} from "../hooks/useLyrics";
import {useEvent} from "../hooks/useEvent";
import {lineAt, toRows, type LyricRow} from "../lib/lyrics";
import type {LyricsPrefs, Track} from "../types";

type Props = {
  track: Track;
  playing: boolean;
  lyrics: LyricsApi;
  prefs: LyricsPrefs;
  onPrefs: (change: Partial<LyricsPrefs>) => void;
  /** Position of what is audible now, in seconds. */
  position: () => number;
  onSeek: (seconds: number) => void;
  onChoose: () => void;
};

/** Time without scrolling after which the current line is followed again. */
const FOLLOW_AGAIN_MS = 5000;
const OFFSET_STEP = 0.1;
/** Lines light up slightly early, so that reading keeps up with singing. */
const LEAD = 0.12;

const reducedMotion = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;
const fraction = (value: number, start: number, end: number) =>
  Math.max(0, Math.min(1, end > start ? (value - start) / (end - start) : value >= start ? 1 : 0));

type RowProps = {row: LyricRow; index: number; state: "past" | "now" | "next"; timed: boolean; prefs: LyricsPrefs; onSeek: (row: LyricRow) => void};

const Row = memo(function Row({row, index, state, timed, prefs, onSeek}: RowProps) {
  if (row.break) {
    return (
      <button type="button" className={`lyric-row lyric-break ${state}`} data-row={index} onClick={() => onSeek(row)} aria-label="Passage without singing">
        <i /><i /><i />
      </button>
    );
  }
  const content = (
    <>
      {prefs.romanized && row.romanized ? <small className="lyric-romanized">{row.romanized}</small> : null}
      <span className="lyric-text">
        {row.words && state === "now"
          ? row.words.map((word, i) => <span className="lyric-word" key={i}>{word.text}</span>)
          : row.text || "\u00a0"}
      </span>
      {prefs.translation && row.translation ? <small className="lyric-translation">{row.translation}</small> : null}
    </>
  );
  return timed
    ? <button type="button" className={`lyric-row ${state}`} data-row={index} aria-current={state === "now" || undefined} onClick={() => onSeek(row)}>{content}</button>
    : <p className="lyric-row plain">{content}</p>;
});

export const LyricsPanel = memo(function LyricsPanel({track, playing, lyrics, prefs, onPrefs, position, onSeek, onChoose}: Props) {
  const {record, status} = lyrics;
  const text = record?.lyrics;
  const synced = Boolean(text?.synced);
  const offset = record?.offset ?? 0;
  const rows = useMemo(() => (text ? toRows(text) : []), [text]);
  const [active, setActive] = useState(-1);
  const [free, setFree] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const activeRef = useRef(-1);
  const returnTimer = useRef<number | undefined>(undefined);

  /** Bring the panel to a time: the current line, and the share of each word that was sung. */
  const update = useEvent(() => {
    const now = position() - offset;
    const index = lineAt(rows, now + LEAD);
    if (index !== activeRef.current) {
      activeRef.current = index;
      setActive(index);
    }
    const row = rows[index];
    const node = list.current?.querySelector<HTMLElement>(`[data-row="${index}"]`);
    if (!row || !node) return;
    if (row.break) {
      const parts = node.children;
      const done = fraction(now, row.start, row.end) * parts.length;
      for (let i = 0; i < parts.length; i += 1) {
        (parts[i] as HTMLElement).style.setProperty("--sung", String(Math.max(0, Math.min(1, done - i))));
      }
    } else if (row.words) {
      const words = node.querySelectorAll<HTMLElement>(".lyric-word");
      words.forEach((word, i) => {
        const time = row.words?.[i];
        if (time) word.style.setProperty("--sung", `${(fraction(now, time.start, time.end) * 100).toFixed(1)}%`);
      });
    }
  });

  useEffect(() => {
    if (!synced) return;
    if (!playing) {
      // Seeking while paused still moves the lines.
      update();
      const timer = window.setInterval(update, 200);
      return () => window.clearInterval(timer);
    }
    let request = 0;
    const tick = () => {
      update();
      request = requestAnimationFrame(tick);
    };
    request = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(request);
  }, [synced, playing, update, rows]);

  const centre = useCallback((behavior: ScrollBehavior) => {
    const box = list.current;
    if (!box) return;
    const node = box.querySelector<HTMLElement>(`[data-row="${activeRef.current}"]`);
    const top = node ? node.offsetTop + node.offsetHeight / 2 - box.clientHeight * 0.42 : 0;
    box.scrollTo({top: Math.max(0, top), behavior: reducedMotion() ? "auto" : behavior});
  }, []);

  // A new text starts at its own position.
  useEffect(() => {
    activeRef.current = -1;
    setActive(-1);
    setFree(false);
    if (list.current) list.current.scrollTop = 0;
  }, [rows]);

  useEffect(() => {
    if (synced && !free) centre("smooth");
  }, [active, synced, free, centre, prefs.translation, prefs.romanized]);

  useEffect(() => {
    const box = list.current;
    if (!box || !synced) return;
    const observer = new ResizeObserver(() => {
      if (!free) centre("auto");
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [synced, free, centre]);

  useEffect(() => () => window.clearTimeout(returnTimer.current), []);

  const browse = () => {
    if (!synced) return;
    setFree(true);
    window.clearTimeout(returnTimer.current);
    returnTimer.current = window.setTimeout(() => setFree(false), FOLLOW_AGAIN_MS);
  };
  const follow = () => {
    window.clearTimeout(returnTimer.current);
    setFree(false);
  };
  const seek = useEvent((row: LyricRow) => {
    onSeek(Math.max(0, row.start + offset));
    follow();
  });
  const shift = (by: number) => {
    if (record) void lyrics.save({...record, manual: true, offset: Math.round((offset + by) * 10) / 10});
  };

  const language = useMemo(() => {
    const all = rows.map((row) => row.text).join("");
    return /[\u3040-\u30ff]/.test(all) ? "ja" : /[\uac00-\ud7af]/.test(all) ? "ko" : /[\u4e00-\u9fff]/.test(all) ? "zh" : undefined;
  }, [rows]);
  const translated = rows.some((row) => row.translation);
  const romanized = rows.some((row) => row.romanized);
  const message = status === "loading" ? null
    : status === "failed" ? "The lyrics services cannot be reached."
      : status === "off" ? "Automatic lyrics are turned off in the settings."
        : text?.instrumental ? "Instrumental" : "No lyrics were found.";

  return (
    <section className="lyrics-panel" aria-label={`Lyrics of ${track.title}`}>
      <div className="lyrics-tools">
        {synced && record ? (
          <span className="lyrics-offset" role="group" aria-label="Lyrics timing">
            <button type="button" onClick={() => shift(-OFFSET_STEP)} title="Show lyrics 0.1 s earlier" aria-label="Lyrics earlier"><Minus size={13} /></button>
            <output title="Timing correction">{offset > 0 ? "+" : offset < 0 ? "−" : ""}{Math.abs(offset).toFixed(1)} s</output>
            <button type="button" onClick={() => shift(OFFSET_STEP)} title="Show lyrics 0.1 s later" aria-label="Lyrics later"><Plus size={13} /></button>
          </span>
        ) : null}
        {romanized ? (
          <button type="button" className={prefs.romanized ? "on" : ""} aria-pressed={prefs.romanized} onClick={() => onPrefs({romanized: !prefs.romanized})} title="Pronunciation in Latin letters">Aa</button>
        ) : null}
        {translated ? (
          <button type="button" className={prefs.translation ? "on" : ""} aria-pressed={prefs.translation} aria-label="Translation" onClick={() => onPrefs({translation: !prefs.translation})} title="Translation"><Languages size={15} /></button>
        ) : null}
        {!track.external ? (
          <button type="button" onClick={onChoose} aria-label="Choose lyrics" title="Choose other lyrics or a file"><Search size={15} /></button>
        ) : null}
        <button type="button" onClick={() => onPrefs({shown: false})} aria-label="Hide lyrics" title="Hide lyrics (L)"><X size={15} /></button>
      </div>

      {rows.length ? (
        <div
          ref={list}
          lang={language}
          className={`lyrics-lines ${synced ? "synced" : ""} ${free ? "browsing" : ""}`}
          onWheel={browse}
          onTouchMove={browse}
          onPointerDown={(event) => {
            if (event.target === event.currentTarget) browse();
          }}
        >
          {rows.map((row, index) => (
            <Row
              key={index}
              row={row}
              index={index}
              state={index === active ? "now" : index < active ? "past" : "next"}
              timed={synced}
              prefs={prefs}
              onSeek={seek}
            />
          ))}
          <p className="lyrics-source">
            {text?.source === "File" ? "From the lyrics file beside the song"
              : text?.source === "Embedded" ? "From the audio file"
                : text?.source === "Imported" ? "Imported file" : `Source: ${text?.source}`}
            {synced ? "" : " · without timing"}
          </p>
        </div>
      ) : (
        <div className="lyrics-message" role="status">
          {message ? <p>{message}</p> : <LoaderCircle className="spin" size={22} aria-label="Looking for lyrics" />}
          {status === "failed" ? <button type="button" className="secondary-button" onClick={lyrics.retry}>Try again</button> : null}
          {(status === "none" || status === "off") && !track.external ? (
            <button type="button" className="secondary-button" onClick={onChoose}><Search size={14} />Search for lyrics…</button>
          ) : null}
        </div>
      )}
      {free && active >= 0 ? (
        <button type="button" className="lyrics-return" onClick={follow}><LocateFixed size={14} />Current line</button>
      ) : null}
    </section>
  );
});
