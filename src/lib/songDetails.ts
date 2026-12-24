import type {Track} from "../types";
import {splitCredit} from "./artists";
import {CONFIDENT, artistScore, eastAsian, fold, isOtherCut, matchScore, titleScore, versionsOf} from "./lyrics";
import {guessSongs, isMessyTitle, tidyTitle, type Guess} from "./songNames";

/** One song in a catalogue. */
export type SongHit = {
  source: string;
  title: string;
  aliases: string[];
  artist: string;
  album: string;
  /** Seconds; 0 when unknown. */
  duration: number;
  /** Album artwork. */
  url: string;
};
export type SongSearch = {hits: SongHit[]; /** Every service answered. */ complete: boolean};

/** What the song lacks, as reported by the desktop library. */
export type DetailsLookup = {
  /** Title in the file, or the file name without a title tag. */
  name: string;
  tagged: boolean;
  /** The shown title was edited or already corrected. */
  corrected: boolean;
  artistMissing: boolean;
  albumMissing: boolean;
  coverMissing: boolean;
  /** No lookup before this time (ms). */
  retryAt: number;
};

export type FoundDetails = {title?: string; artist?: string; album?: string; coverUrl?: string};
export type DetailsResult = {found: FoundDetails; /** A release was recognized. */ matched: boolean; complete: boolean};

const DAY = 24 * 3600 * 1000;
export const RETRY_FOUND_MS = 60 * DAY;
export const RETRY_NONE_MS = 14 * DAY;
export const RETRY_SOON_MS = 3600 * 1000;

/** Requests per song at most. */
const MAX_SEARCHES = 4;

const wantsTitle = (lookup: DetailsLookup, artist: string) =>
  !lookup.corrected && (!lookup.tagged || isMessyTitle(lookup.name, artist));

export function needsDetails(track: Track, now = Date.now()): boolean {
  const {lookup} = track;
  if (!lookup || track.external || now < lookup.retryAt) return false;
  return lookup.artistMissing || lookup.albumMissing || lookup.coverMissing || wantsTitle(lookup, track.artist);
}

const COLLECTION = /\b(?:best of|greatest hits|hits|karaoke|tribute|playlist|now that's)\b|精选|精選|合集|热歌|抖音/i;

/** "Song (feat. B)" by "A" becomes "Song" by "A, B". */
export function normalizeHit(hit: SongHit): SongHit {
  const featured = /\s*[([](?:feat|ft)\.?\s+([^)\]]+)[)\]]/i.exec(hit.title);
  const names = featured ? splitCredit(featured[1].replace(/\s+&\s+/g, ", ")) : [];
  const credit = splitCredit(hit.artist);
  const added = names.filter((name) => !credit.some((known) => fold(known) === fold(name)));
  return {
    ...hit,
    title: (featured ? hit.title.replace(featured[0], "") : hit.title).trim(),
    artist: [hit.artist.trim(), ...added].filter(Boolean).join(", "),
    album: hit.album.replace(/\s+-\s+(?:Single|EP)$/i, "").trim(),
  };
}

type Rated = {hit: SongHit; score: number};

const COVER = /\bcover(?:ed)?\b|翻唱|翻自|歌ってみた/i;

/** Live, remix and similar marks must agree, or the release is another recording. */
const sameVersion = (name: string, hit: SongHit) => {
  const ours = versionsOf(name);
  const title = versionsOf(hit.title);
  const all = versionsOf(`${hit.title} ${hit.album}`);
  // Covers often reuse the backing track, so not even the length tells them apart.
  if (COVER.test(`${hit.title} ${hit.artist} ${hit.album}`) && !COVER.test(name)) return false;
  return ours.every((is, index) => (is ? all[index] : !title[index]));
};

const sharesArtist = (a: SongHit, b: SongHit) => artistScore(a.artist, b.artist) >= 0.9;

/**
 * A title alone is weak evidence: the length must agree as well, and either
 * nobody else has a song of that name or both catalogues name the same artist.
 */
function matchTitleOnly(guess: Guess, duration: number, hits: SongHit[]): Rated[] {
  if (!duration) return [];
  const named = hits.filter((hit) => titleScore(guess.title, [hit.title, ...hit.aliases]) >= 0.9);
  const same = named.filter((hit) => hit.duration > 0 && Math.abs(hit.duration - duration) <= 1);
  if (!same.length || !same.every((hit) => sharesArtist(same[0], hit))) return [];
  const agreed = new Set(same.map((hit) => hit.source)).size > 1;
  const letters = [...fold(guess.title)].length;
  const distinctive = letters >= (eastAsian(guess.title) ? 5 : 12);
  if (!agreed && !(distinctive && named.every((hit) => sharesArtist(same[0], hit)))) return [];
  return same.map((hit) => ({hit, score: 0.85}));
}

/** The best release for one reading of the name, or null. */
export function chooseHit(name: string, guess: Guess, duration: number, found: SongHit[]): SongHit | null {
  const hits = found.map(normalizeHit).filter((hit) => hit.title && hit.artist && sameVersion(name, hit));
  const song = {title: guess.title, artist: guess.artist, album: name, duration};
  let rated: Rated[];
  if (guess.artist) {
    const all = hits.map((hit) => ({hit, score: matchScore(song, hit)}));
    rated = all.filter((item) => item.score >= CONFIDENT);
    // Videos often have an intro: names are right although the length differs.
    if (!rated.length) rated = all.filter((item) => isOtherCut(song, {...item.hit, score: item.score}));
  } else {
    rated = matchTitleOnly(guess, duration, hits);
  }
  const preferred = eastAsian(name) ? "NetEase" : "Apple Music";
  const value = ({hit, score}: Rated) => score
    + titleScore(guess.title, [hit.title]) * 0.2
    + (hit.source === preferred ? 0.03 : 0)
    + (hit.album ? 0.03 : 0)
    - (COLLECTION.test(hit.album) || versionsOf(hit.album).some(Boolean) ? 0.05 : 0)
    - Math.min(5, Math.abs(hit.duration - duration)) * 0.01;
  return rated.sort((a, b) => value(b) - value(a))[0]?.hit ?? null;
}

/** The title of the release in the language and script of the file name. */
export function releaseTitle(guess: Guess, hit: SongHit): string {
  if (titleScore(guess.title, [hit.title]) >= 0.9) return hit.title;
  const alias = hit.aliases.find((name) => titleScore(guess.title, [name]) >= 0.96);
  if (alias) return alias;
  // Traditional and simplified characters.
  return eastAsian(guess.title) && eastAsian(hit.title) ? guess.title : hit.title;
}

/** Look one song up. Rejects when no service can be reached. */
export async function findDetails(track: Track, search: (title: string, artist: string) => Promise<SongSearch>): Promise<DetailsResult> {
  const lookup = track.lookup;
  if (!lookup) return {found: {}, matched: false, complete: true};
  // An edited or corrected title says more than the one in the file.
  const name = lookup.corrected ? track.title : lookup.name;
  const known = lookup.artistMissing ? "" : track.artist;
  const guesses = guessSongs(name, known);
  if (lookup.corrected && !known) {
    // The file name may still tell the artist that the shorter title lost.
    guesses.unshift(...guessSongs(lookup.name).filter((guess) => guess.artist && titleScore(guess.title, [name]) >= 0.9));
  }
  const queries = guesses.map((guess) => ({guess, artist: guess.artist.split(",")[0].trim()}));
  // Long credits can hide a song from the search, so the title is also tried alone.
  if (queries[0]?.artist) queries.splice(1, 0, {guess: queries[0].guess, artist: ""});

  let complete = true;
  let hit: SongHit | null = null;
  for (const {guess, artist} of queries.slice(0, MAX_SEARCHES)) {
    const answer = await search(guess.title, artist);
    complete &&= answer.complete;
    hit = chooseHit(name, guess, track.duration, answer.hits);
    if (hit) {
      hit = {...hit, title: releaseTitle(guess, hit)};
      break;
    }
  }

  const found: FoundDetails = {};
  const retitle = wantsTitle(lookup, track.artist);
  if (hit) {
    if (retitle) found.title = hit.title;
    if (lookup.artistMissing) found.artist = hit.artist;
    if (lookup.albumMissing && hit.album) found.album = hit.album;
    if (lookup.coverMissing && hit.url) found.coverUrl = hit.url;
  } else if (retitle && complete) {
    const tidy = tidyTitle(name);
    if (tidy !== name) found.title = tidy;
  }
  return {found, matched: Boolean(hit), complete};
}
