import {artistKey, splitCredit} from "./artists";
import type {Track} from "../types";

/** Times are in seconds. */
export type LyricWord = {text: string; start: number; end: number};
export type LyricLine = {
  text: string;
  start: number;
  end: number;
  /** Present when the source times single words or syllables. */
  words?: LyricWord[];
  translation?: string;
  romanized?: string;
};
export type LyricsSource = "LRCLIB" | "NetEase" | "File" | "Embedded" | "Imported";

export type Lyrics = {
  source: LyricsSource;
  /** Without timing, `start` and `end` of every line are 0. */
  synced: boolean;
  instrumental?: boolean;
  lines: LyricLine[];
};

/** One search result. NetEase delivers the text in a second step. */
export type LyricsCandidate = {
  key: string;
  source: "LRCLIB" | "NetEase";
  id: number;
  title: string;
  /** Alternative and translated titles. */
  aliases: string[];
  artist: string;
  album: string;
  /** Seconds; 0 when unknown. */
  duration: number;
  /** 0–1 */
  score: number;
  lyrics?: Lyrics;
};

/** What is stored per song. `for` tells whether the song details changed since. */
export type LyricsRecord = {
  version: 1;
  status: "found" | "none";
  /** Chosen, imported or removed by the listener: never replaced automatically. */
  manual: boolean;
  for: string;
  checkedAt: number;
  /** Seconds added to every time; positive shows the lines later. */
  offset: number;
  lyrics?: Lyrics;
};

const BREAK_MIN = 7;

// ---------------------------------------------------------------- parsing

const TIME = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const seconds = (minutes: string, secs: string, fraction = "") =>
  Number(minutes) * 60 + Number(secs) + (fraction ? Number(fraction) / 10 ** fraction.length : 0);

/** "作词 : …", "Composer: …" and similar lines name the staff and are not sung. */
const CREDIT = new RegExp(
  "^\\s*(?:"
  + "[\\u4e00-\\u9fff\\u3040-\\u30ff/、・ ]{0,8}(?:作?[词詞曲]|作家|编曲|編曲|制作人?|製作人?|监制|監製|混音|母带|母帶|录音|錄音|和声|和聲|演唱|原唱|翻唱|歌手|吉他|贝斯|鼓|键盘|钢琴|弦乐|弦樂|小提琴|大提琴|中提琴|长笛|人声|指挥|乐团|合唱|出品|发行|發行|统筹|策划|企划|企劃|翻译|翻譯|配唱|音乐总监|工程师|工作室|公司|艺人|OP|SP|ISRC)[\\u4e00-\\u9fff ]{0,6}"
  + "|(?:lyrics?|lyricist|written|music|composer|composed|arranger|arranged|arrangement|producer|produced|vocals?|mixed|mixing|mastered|mastering|recorded|recording|guitars?|bass|drums?|piano|keyboards?|strings|violin|viola|cello|publisher|copyright|op|sp|isrc)(?:\\s+(?:by|engineer|producer|studio))?"
  + ")(?:\\s*[(（][^)）]{0,40}[)）])?\\s*[:：]",
  "i",
);
/** "编曲 Arranger : …", a role in two languages. */
const BILINGUAL_CREDIT = /^\s*[\u4e00-\u9fff/、・ ]{2,14}\s*[A-Za-z][A-Za-z .&/-]{1,40}\s*[:：]/;
/** Placeholders between lines or for lines without a translation. */
const PLACEHOLDER = /^[/／]+$/;
const isSung = (text: string) => !CREDIT.test(text) && !BILINGUAL_CREDIT.test(text) && !PLACEHOLDER.test(text);
const NO_SINGING = /纯音乐|純音樂|此歌曲为没有填词|instrumental$/i;

type Timed = {start: number; text: string};

/** Lines of an LRC text, sorted; repeated time stamps are expanded and `[offset:]` is applied. */
function lrcLines(text: string): Timed[] {
  const shift = Number(/\[offset:\s*([+-]?\d+)\s*\]/i.exec(text)?.[1] ?? 0) / 1000;
  const lines: Timed[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const times = [...raw.matchAll(TIME)];
    if (!times.length) continue;
    const content = raw.replace(TIME, "").trim();
    for (const [, minutes, secs, fraction] of times) {
      lines.push({start: Math.max(0, seconds(minutes, secs, fraction) - shift), text: content});
    }
  }
  return lines.sort((a, b) => a.start - b.start);
}

/** Close every line at the start of the next one, and drop credits and empty lines. */
function finish(lines: LyricLine[]): LyricLine[] {
  const closed = lines.map((line, index) => {
    const next = lines.slice(index + 1).find((item) => item.start > line.start)?.start ?? line.start + 8;
    const end = line.end > line.start ? Math.min(line.end, Math.max(next, line.words?.at(-1)?.end ?? 0)) : next;
    return {...line, end};
  });
  return closed.filter((line) => line.text && isSung(line.text));
}

/** `<mm:ss.xx>` marks inside an enhanced LRC line. */
function inlineWords(line: Timed, end: number): Pick<LyricLine, "text" | "words"> {
  const parts = line.text.split(/<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/);
  if (parts.length < 5) return {text: line.text};
  const words: LyricWord[] = [];
  if (parts[0].trim()) words.push({text: parts[0], start: line.start, end: line.start});
  for (let i = 1; i < parts.length; i += 4) {
    const start = seconds(parts[i], parts[i + 1], parts[i + 2]);
    const last = words.at(-1);
    if (last) last.end = Math.max(last.start, start);
    if (parts[i + 3]) words.push({text: parts[i + 3], start, end});
  }
  return {text: words.map((word) => word.text).join("").trim(), words};
}

export function parseLrc(text: string): LyricLine[] {
  const timed = lrcLines(text);
  return finish(timed.map((line, index) => {
    const end = timed[index + 1]?.start ?? line.start + 8;
    return {start: line.start, end: 0, ...inlineWords(line, end)};
  }));
}

/** NetEase word timing: `[start,length](start,length,0)word…` in milliseconds. */
export function parseYrc(text: string): LyricLine[] {
  const lines: LyricLine[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const head = /^\[(\d+),(\d+)\]/.exec(raw);
    if (!head) continue;
    const words = [...raw.slice(head[0].length).matchAll(/\((\d+),(\d+),\d+\)((?:(?!\(\d+,\d+,\d+\)).)*)/g)]
      .map(([, start, length, word]) => ({text: word, start: Number(start) / 1000, end: (Number(start) + Number(length)) / 1000}))
      .filter((word) => word.text);
    const start = Number(head[1]) / 1000;
    lines.push({
      text: words.map((word) => word.text).join("").trim(),
      start,
      end: start + Number(head[2]) / 1000,
      words,
    });
  }
  return finish(lines.sort((a, b) => a.start - b.start));
}

const unquote = (value: string) => {
  if (value.startsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
  if (value.startsWith("\"")) {
    try {
      return JSON.parse(value) as string;
    } catch {
      return value.slice(1, -1);
    }
  }
  return value;
};

/** The word-timed part of LRCLIB's YAML document; its layout is fixed. */
export function parseLyricsfile(text: string): LyricLine[] {
  const lines: LyricLine[] = [];
  const body = text.slice(Math.max(0, text.search(/^lines:/m)));
  let target: LyricLine | LyricWord | null = null;
  for (const raw of body.split(/\r?\n/)) {
    const entry = /^(\s*)(- )?(text|start_ms|end_ms): (.*)$/.exec(raw);
    if (!entry) {
      if (/^\S/.test(raw) && !raw.startsWith("lines:") && !raw.startsWith("-")) break;
      continue;
    }
    const [, indent, first, name, value] = entry;
    if (first) {
      target = {text: "", start: 0, end: 0};
      const line = lines.at(-1);
      if (indent && line) (line.words ??= []).push(target);
      else lines.push(target);
    }
    if (!target) continue;
    if (name === "text") target.text = unquote(value);
    else target[name === "start_ms" ? "start" : "end"] = Number(value) / 1000;
  }
  for (const line of lines) {
    line.text = line.text.trim();
    line.words?.forEach((word, index, words) => {
      if (word.end <= word.start) word.end = words[index + 1]?.start ?? Math.max(line.end, word.start);
    });
  }
  return finish(lines);
}

/** Lines whose words are all one piece carry no word timing worth showing. */
function hasWordTiming(lines: LyricLine[]): boolean {
  const split = lines.filter((line) => (line.words?.length ?? 0) > 1).length;
  return lines.length > 0 && split >= lines.length / 2;
}

const withoutWords = (lines: LyricLine[]) => lines.map(({words: _, ...line}) => line);

/** Attach a second text with its own time stamps to the nearest lines. */
function attach(lines: LyricLine[], text: string | undefined, field: "translation" | "romanized") {
  if (!text) return;
  for (const extra of lrcLines(text)) {
    if (!extra.text || !isSung(extra.text)) continue;
    let best: LyricLine | null = null;
    for (const line of lines) {
      if (!best || Math.abs(line.start - extra.start) < Math.abs(best.start - extra.start)) best = line;
    }
    if (best && Math.abs(best.start - extra.start) < 0.6 && best.text !== extra.text) best[field] ??= extra.text;
  }
}

function plainLines(text: string): LyricLine[] {
  return text.split(/\r?\n/).map((line) => line.trim())
    .filter((line) => isSung(line) && !/^\[[a-z]+:.*\]$/i.test(line))
    .map((line) => ({text: line, start: 0, end: 0}))
    // One empty line separates verses; more carry no meaning.
    .filter((line, index, lines) => line.text || (index > 0 && lines[index - 1].text))
    .filter((line, index, lines) => line.text || index < lines.length - 1);
}

/** Lyrics from any text: LRC with or without word marks, or plain lines. */
export function parseLyricsText(text: string, source: LyricsSource): Lyrics | null {
  const synced = parseLrc(text);
  if (synced.length) {
    if (synced.length < 4 && synced.some((line) => NO_SINGING.test(line.text))) return {source, synced: false, instrumental: true, lines: []};
    return {source, synced: true, lines: hasWordTiming(synced) ? synced : withoutWords(synced)};
  }
  const lines = plainLines(text);
  if (lines.length < 4 && lines.some((line) => NO_SINGING.test(line.text))) return {source, synced: false, instrumental: true, lines: []};
  return lines.length ? {source, synced: false, lines} : null;
}

type NeteaseLyric = Partial<Record<"lrc" | "tlyric" | "romalrc" | "yrc" | "ytlrc" | "yromalrc", {lyric?: string | null}>> & {
  nolyric?: boolean;
  pureMusic?: boolean;
};

export function fromNetease(answer: unknown): Lyrics | null {
  const data = (answer ?? {}) as NeteaseLyric;
  if (data.nolyric || data.pureMusic) return {source: "NetEase", synced: false, instrumental: true, lines: []};
  const text = data.lrc?.lyric ?? "";
  const basic = parseLyricsText(text, "NetEase");
  if (basic?.instrumental) return basic;
  const words = parseYrc(data.yrc?.lyric ?? "");
  // Word timing sometimes covers only a part of the song.
  const detailed = hasWordTiming(words) && words.length >= (basic?.lines.length ?? 0) * 0.7;
  const lyrics: Lyrics | null = detailed ? {source: "NetEase", synced: true, lines: words} : basic;
  if (!lyrics?.synced) return lyrics;
  attach(lyrics.lines, (detailed && data.ytlrc?.lyric) || data.tlyric?.lyric || undefined, "translation");
  attach(lyrics.lines, (detailed && data.yromalrc?.lyric) || data.romalrc?.lyric || undefined, "romanized");
  return lyrics;
}

type LrclibItem = {
  id: number;
  trackName?: string;
  name?: string;
  artistName?: string;
  albumName?: string;
  duration?: number;
  instrumental?: boolean;
  hasWordSync?: boolean;
  plainLyrics?: string | null;
  syncedLyrics?: string | null;
  lyricsfile?: string | null;
};

function fromLrclib(item: LrclibItem): Lyrics | null {
  if (item.instrumental) return {source: "LRCLIB", synced: false, instrumental: true, lines: []};
  const words = item.hasWordSync && item.lyricsfile ? parseLyricsfile(item.lyricsfile) : [];
  if (hasWordTiming(words)) return {source: "LRCLIB", synced: true, lines: words};
  return parseLyricsText(item.syncedLyrics || item.plainLyrics || "", "LRCLIB");
}

// --------------------------------------------------------------- matching

const VERSIONS = [
  /\blive\b|现场|現場/i, /\bremix(?:ed)?\b/i, /\bcover\b|翻唱|翻自/i, /instrumental|伴奏|off ?vocal|karaoke|カラオケ|纯音乐|inst\.?\)/i,
  /\bpiano\b|钢琴|鋼琴/i, /\bacoustic\b/i, /sped up|speed up|nightcore|加速/i, /slowed|reverb|降调|降速/i, /\bdemo\b/i,
  /\b8d\b|3d环绕/i, /tv ?(?:size|ver)|short ver|片段/i, /orchestra|管弦/i,
];
export const versionsOf = (title: string) => VERSIONS.map((pattern) => pattern.test(title));

export const fold = (text: string) => text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
/** Without "(English Version)", "- Live" and similar additions. */
const baseTitle = (title: string) =>
  title.normalize("NFKC").replace(/[([{【「『〈][^)\]}】」』〉]*[)\]}】」』〉]/g, " ").replace(/\s[-–—~].*$/, "").trim() || title;

/** 0–1 from the longest common subsequence. */
function similarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  let row = new Array<number>(b.length + 1).fill(0);
  for (const char of a) {
    const next = [0];
    for (let j = 0; j < b.length; j += 1) next.push(char === b[j] ? row[j] + 1 : Math.max(row[j + 1], next[j]));
    row = next;
  }
  return 2 * row[b.length] / (a.length + b.length);
}

export function titleScore(wanted: string, titles: string[]): number {
  const full = fold(wanted);
  const base = fold(baseTitle(wanted));
  return Math.max(0, ...titles.map((title) => {
    if (fold(title) === full) return 1;
    const other = fold(baseTitle(title));
    if (other === base) return 0.96;
    // "无中生有 Ex Nihilo" for "Ex Nihilo"
    if (base.length >= 2 && title.split(/\s+/).some((_, from, parts) => (
      from > 0 && (fold(parts.slice(0, from).join("")) === base || fold(parts.slice(from).join("")) === base)
    ))) return 0.92;
    return similarity(base, other) * 0.9;
  }));
}

export function artistScore(wanted: string, credit: string): number {
  if (!wanted || wanted === "Unknown artist") return 0.5;
  const ours = splitCredit(wanted).map(artistKey);
  const theirs = splitCredit(credit).map(artistKey);
  let best = 0;
  for (const a of ours) for (const b of theirs) {
    const [short, long] = a.length < b.length ? [a, b] : [b, a];
    best = Math.max(best, a === b ? 1 : short.length >= 4 && long.includes(short) ? 0.92 : similarity(a, b) * 0.9);
  }
  return best;
}

export const eastAsian = (text: string) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
/** Names in different scripts cannot be compared, so a mismatch says nothing. */
const otherScript = (a: string, b: string) => eastAsian(a) !== eastAsian(b);

/** Seconds; lengths this close practically only occur for the same recording. */
const SAME_LENGTH = 0.35;

const lengthScore = (difference: number) =>
  difference <= 1.5 ? 1 : difference <= 3 ? 0.9 : difference <= 5 ? 0.65 : difference <= 10 ? 0.3 : 0;

type Song = Pick<Track, "title" | "artist" | "album" | "duration">;

/** Lowest score that is used without asking. */
export const CONFIDENT = 0.8;

/** How likely a candidate is the same recording, 0–1. */
export function matchScore(song: Song, candidate: Pick<LyricsCandidate, "title" | "aliases" | "artist" | "album" | "duration">): number {
  const title = titleScore(song.title, [candidate.title, ...candidate.aliases]);
  const artist = artistScore(song.artist, candidate.artist);
  const known = song.duration > 0 && candidate.duration > 0;
  const difference = Math.abs(song.duration - candidate.duration);
  const length = known ? lengthScore(difference) : 0.5;
  const ours = versionsOf(`${song.title} ${song.album}`);
  const theirs = versionsOf(candidate.title);
  const inTitle = versionsOf(song.title);
  const otherVersion = theirs.some((is, index) => is && !ours[index])
    || (inTitle.some((is, index) => is && !theirs[index]) && !(known && difference <= SAME_LENGTH && artist >= 0.9));
  let score = title * 0.45 + artist * 0.3 + length * 0.25;
  const exact = known && difference <= SAME_LENGTH;
  // The same title by an unrelated artist, or another cut of the song, is not a match.
  // An exact length outweighs a title in traditional characters or a name in another script.
  if (title < 0.8) score = exact && title >= 0.5 && artist >= 0.9 && eastAsian(song.title) && eastAsian(candidate.title) ? 0.82 : Math.min(score, 0.5);
  if (artist < 0.75) {
    score = title >= 0.96 && exact && otherScript(song.artist, candidate.artist)
      ? 0.82
      : Math.min(score, title >= 0.96 && known && length === 1 ? 0.7 : 0.5);
  }
  if (length <= 0.3) score = Math.min(score, 0.6);
  if (otherVersion) score = Math.min(score * 0.85, 0.74);
  return score;
}

/**
 * The same song in a cut of a different length: its words are right, its
 * timing is not.
 */
export function isOtherCut(song: Song, candidate: Pick<LyricsCandidate, "title" | "aliases" | "artist" | "duration" | "score">): boolean {
  const difference = Math.abs(song.duration - candidate.duration);
  return candidate.score >= 0.55 && difference > 5 && difference <= 30
    && titleScore(song.title, [candidate.title, ...candidate.aliases]) >= 0.96
    && artistScore(song.artist, candidate.artist) >= 0.9
    && !versionsOf(candidate.title).some((is, index) => is && !versionsOf(song.title)[index]);
}

export const withoutTiming = (lyrics: Lyrics): Lyrics => ({
  ...lyrics,
  synced: false,
  lines: lyrics.lines.map(({words: _, ...line}) => ({...line, start: 0, end: 0})),
});

type NeteaseSong = {
  id: number;
  name?: string;
  tns?: string[] | null;
  alia?: string[] | null;
  ar?: Array<{name?: string | null; alias?: string[]; tns?: string[]}>;
  al?: {name?: string | null};
  dt?: number;
};

export function toCandidates(song: Song, found: {lrclib: unknown; netease: unknown}): LyricsCandidate[] {
  const candidates: LyricsCandidate[] = [];
  for (const item of Array.isArray(found.lrclib) ? found.lrclib as LrclibItem[] : []) {
    const lyrics = fromLrclib(item);
    if (!lyrics) continue;
    candidates.push({
      key: `lrclib-${item.id}`, source: "LRCLIB", id: item.id, title: item.trackName ?? item.name ?? "", aliases: [],
      artist: item.artistName ?? "", album: item.albumName ?? "", duration: item.duration ?? 0, score: 0, lyrics,
    });
  }
  for (const item of Array.isArray(found.netease) ? found.netease as NeteaseSong[] : []) {
    const artists = (item.ar ?? []).flatMap((artist) => artist.name ?? []);
    candidates.push({
      key: `netease-${item.id}`, source: "NetEase", id: item.id, title: item.name ?? "", aliases: [...item.tns ?? [], ...item.alia ?? []],
      artist: artists.join(", "), album: item.al?.name ?? "", duration: (item.dt ?? 0) / 1000, score: 0,
    });
  }
  for (const candidate of candidates) candidate.score = matchScore(song, candidate);
  return candidates.sort((a, b) => b.score - a.score);
}

/** Among lyrics of the right song: timing first, then word timing and translation. */
export function usefulness(lyrics: Lyrics): number {
  if (lyrics.instrumental) return 0.5;
  if (!lyrics.synced) return 1;
  return 4
    + (lyrics.lines.some((line) => line.words) ? 2 : 0)
    + (lyrics.lines.some((line) => line.translation) ? 1 : 0)
    + (lyrics.lines.some((line) => line.romanized) ? 0.5 : 0);
}

export const songKey = (song: Song) => [song.title, song.artist, Math.round(song.duration)].join("|");

// --------------------------------------------------------------- playback

/** Index of the line at a time, −1 before the first one. Lines are sorted. */
export function lineAt(lines: readonly {start: number}[], time: number): number {
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (lines[middle].start <= time) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

export type LyricRow = LyricLine & {break?: true};

/** Lines plus one row for each longer passage without singing. */
export function toRows(lyrics: Lyrics): LyricRow[] {
  if (!lyrics.synced) return lyrics.lines;
  const rows: LyricRow[] = [];
  let end = 0;
  for (const line of lyrics.lines) {
    if (line.start - end >= BREAK_MIN) rows.push({break: true, text: "", start: end, end: line.start});
    rows.push(line);
    // Without word timing the end of a line is only the start of the next one.
    end = Math.max(end, line.words?.at(-1)?.end ?? line.end);
  }
  return rows;
}
