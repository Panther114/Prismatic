import {api} from "../api";
import type {Track} from "../types";
import {guessSongs} from "./songNames";
import {
  CONFIDENT, fromNetease, isOtherCut, parseLyricsText, songKey, toCandidates, usefulness, withoutTiming, type Lyrics, type LyricsCandidate, type LyricsRecord,
} from "./lyrics";

/** A song without a result is looked up again after two weeks. */
const RETRY_MS = 14 * 24 * 3600 * 1000;
/** Sooner when one of the services did not answer. */
const SOON_MS = 3600 * 1000;
/** NetEase results whose text is read to compare them with LRCLIB. */
const DEEP = 3;

const isRecord = (value: unknown): value is LyricsRecord =>
  Boolean(value) && (value as LyricsRecord).version === 1 && typeof (value as LyricsRecord).status === "string";

export const newRecord = (track: Track, lyrics: Lyrics | null, manual: boolean, offset = 0): LyricsRecord => ({
  version: 1, status: lyrics ? "found" : "none", manual, for: songKey(track), checkedAt: Date.now(), offset, ...(lyrics ? {lyrics} : {}),
});

type Found = {candidates: LyricsCandidate[]; /** Every service answered. */ complete: boolean};

export async function searchLyrics(track: Track, query?: string): Promise<Found> {
  // The first credited artist finds more than a long list of names.
  const artist = track.artist === "Unknown artist" ? "" : track.artist.split(/[,/;、]/)[0].trim();
  const title = track.title.replace(/\s*[([（【][^)\]）】]*[)\]）】]\s*/g, " ").trim() || track.title;
  const answer = await api.lyrics.search(title, artist, query);
  return {candidates: toCandidates(track, answer), complete: answer.complete};
}

export async function candidateLyrics(candidate: LyricsCandidate): Promise<Lyrics | null> {
  candidate.lyrics ??= fromNetease(await api.lyrics.fetch(candidate.id)) ?? undefined;
  return candidate.lyrics ?? null;
}

/** Other readings of a title such as "Artist《Title》Lyrics Video" that are tried. */
const READINGS = 2;

/** Best lyrics of the same recording, or null. Rejects without a connection. */
export async function findLyrics(track: Track): Promise<{lyrics: Lyrics | null; complete: boolean}> {
  const readings = guessSongs(track.title, track.artist)
    // A title without an artist is too vague unless it is all there is.
    .filter((guess) => guess.artist && guess.title !== track.title)
    .slice(0, READINGS)
    .map((guess) => ({...track, ...guess, album: `${track.album} ${track.title}`}));
  let complete = true;
  for (const reading of [...readings, track]) {
    const result = await findExact(reading);
    if (result.lyrics) return result;
    complete &&= result.complete;
  }
  return {lyrics: null, complete};
}

async function findExact(track: Track): Promise<{lyrics: Lyrics | null; complete: boolean}> {
  const {candidates, complete} = await searchLyrics(track);
  const best = async (matches: LyricsCandidate[]) => {
    let failed = false;
    await Promise.all(matches.filter((item) => item.source === "NetEase").slice(0, DEEP)
      .map((item) => candidateLyrics(item).catch(() => {
        failed = true;
      })));
    const ranked = matches.flatMap((item) => (item.lyrics ? [{lyrics: item.lyrics, value: usefulness(item.lyrics) + item.score * 2}] : []));
    return {lyrics: ranked.sort((a, b) => b.value - a.value)[0]?.lyrics ?? null, failed};
  };
  const match = await best(candidates.filter((item) => item.score >= CONFIDENT));
  if (match.lyrics) return {lyrics: match.lyrics, complete};
  const other = await best(candidates.filter((item) => isOtherCut(track, item)));
  return {
    lyrics: other.lyrics && !other.lyrics.instrumental ? withoutTiming(other.lyrics) : null,
    complete: complete && !match.failed && !other.failed,
  };
}

const loading = new Map<string, Promise<LyricsRecord | null>>();

async function load(track: Track, online: boolean): Promise<LyricsRecord | null> {
  const stored = await api.lyrics.load(track.id);
  const saved = isRecord(stored.saved) ? stored.saved : null;
  if (saved?.manual) return saved;
  // Text the listener keeps with the song comes before anything from the internet.
  const local = [
    stored.file ? parseLyricsText(stored.file, "File") : null,
    stored.embedded ? parseLyricsText(stored.embedded, "Embedded") : null,
  ].filter((lyrics): lyrics is Lyrics => Boolean(lyrics));
  const offset = saved?.offset ?? 0;
  const timed = local.find((lyrics) => lyrics.synced);
  if (timed) return newRecord(track, timed, false, offset);
  const current = saved?.for === songKey(track);
  if (saved && current && (saved.status === "found" || Date.now() - saved.checkedAt < RETRY_MS)) {
    return saved.status === "none" && local[0] ? newRecord(track, local[0], false) : saved;
  }
  if (!online) return local[0] ? newRecord(track, local[0], false) : null;
  try {
    const {lyrics, complete} = await findLyrics(track);
    const record = newRecord(track, lyrics, false, current ? offset : 0);
    if (!lyrics && !complete) record.checkedAt -= RETRY_MS - SOON_MS;
    if (!track.external) await api.lyrics.save(track.id, record).catch(() => undefined);
    return record.status === "none" && local[0] ? newRecord(track, local[0], false) : record;
  } catch (cause) {
    if (local[0]) return newRecord(track, local[0], false);
    throw cause;
  }
}

/** Stored lyrics, or an online lookup. Null: nothing stored and no lookup allowed. */
export function loadLyrics(track: Track, online: boolean): Promise<LyricsRecord | null> {
  const key = `${track.id}|${songKey(track)}|${online}`;
  let task = loading.get(key);
  if (!task) {
    task = load(track, online).finally(() => loading.delete(key));
    loading.set(key, task);
  }
  return task;
}
