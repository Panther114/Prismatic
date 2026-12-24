import {artistKey} from "./artists";

/**
 * Reads file names and video titles such as "Artist《Title》Lyrics Video".
 * The parts serve only to search the catalogues; what is shown afterwards
 * comes from the release that was found.
 */

export type Guess = {title: string; /** Empty when unknown. */ artist: string};

/** Additions of video and download sites that never belong to a title. */
const SITE_WORDS = new RegExp([
  "official\\s+(?:music\\s+|lyrics?\\s+|hd\\s+|4k\\s+)?(?:video|audio|mv|m/v|visuali[sz]er|version)", "(?:music|lyrics?)\\s+video", "with lyrics", "\\blyrics\\b", "\\bm/?v\\b",
  "\\bvisuali[sz]er\\b", "hi-?res\\b", "\\blossless\\b", "\\b(?:128|192|256|320)\\s?k(?:bps)?\\b", "\\b(?:720|1080|1440|2160)p\\b", "\\b[48]k\\b", "\\b\\d{2,3}\\s?fps\\b",
  "spotisaver", "spotdown", "y2mate", "ytmp3", "free download",
  "[\\u4e00-\\u9fff]*(?:歌词|歌詞|字幕|中字|双语|雙語|纯享|純享|无损|無損|高清|超清|高音质|高音質|完整版|官方)[\\u4e00-\\u9fff]*",
].join("|"), "i");
/** These words also occur in titles, so they count only inside brackets. */
const BRACKET_WORDS = /^(?:.*\b(?:official|video|audio|hd|hq|lyrics?|download)\b.*|flac|mp3|[\w-]{11})$/i;
const YOUTUBE_ID = /^(?=.*[\d_-])(?=.*[A-Za-z])[\w-]{11}$/;

const isNoise = (text: string) => SITE_WORDS.test(text);
const isBracketNoise = (text: string) => isNoise(text) || (BRACKET_WORDS.test(text) && (YOUTUBE_ID.test(text) || !/^[\w-]{11}$/.test(text)));

const BRACKETS = /[([（【［]([^()[\]（）【】［］]*)[)\]）】］]/g;
const QUOTES = /[《「『]([^《》「」『』]+)[》」』]/g;
const EDGES = /^[\s\-–—|｜~_:：,，.·]+|[\s\-–—|｜~_:：,，·]+$/g;
const tight = (text: string) => text.replace(/\s+/g, " ").replace(EDGES, "");

/** Without file name leftovers and bracketed additions of video sites. */
function strip(name: string): string {
  const text = name.replace(/\.(?:mp3|wav|flac|m4a|aac|ogg|opus|mp4|webm)$/i, "");
  return tight((/\s/.test(text) ? text : text.replace(/_/g, " "))
    .replace(/^\s*\d{1,3}\s*[.)、-]\s+/, "")
    .replace(BRACKETS, (whole, inside: string) => (isBracketNoise(inside.trim()) ? " " : whole)));
}

const DASH = /\s+[-–—~]\s+|\s*[|｜]\s*/;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
/** "周杰伦-晴天", but not the hyphen of "HOYO-MiX" or "T-ara". */
const TIGHT_DASH = new RegExp(`(?<=${CJK.source})[-–—]|[-–—](?=${CJK.source})`, "u");

/** "Title Official Video" without the closing words. */
function withoutTail(text: string): string {
  const match = SITE_WORDS.exec(text);
  return match && match.index > 0 && match.index + match[0].length >= text.trimEnd().length ? tight(text.slice(0, match.index)) : text;
}

function segments(text: string): string[] {
  let parts = text.split(DASH);
  if (parts.length === 1 && text.split(TIGHT_DASH).length === 2) parts = text.split(TIGHT_DASH);
  const kept = parts.map(withoutTail).map(tight).filter(Boolean);
  const useful = kept.filter((part) => !isNoise(part));
  return useful.length ? useful : kept;
}

const asArtist = (text: string) => tight(text.replace(/\s+[x×&]\s+/gi, ", ").replace(/^by\s+/i, "").replace(/\s+-\s+Topic$/i, ""));
const FEATURED = /\s*[([]?\b(?:feat|ft)\.?\s.*$/i;
const asTitle = (text: string) => tight(text.replace(FEATURED, "")) || text;

/** Possible readings of a name, the most likely first. */
export function guessSongs(name: string, artist = ""): Guess[] {
  const known = artist === "Unknown artist" ? "" : artist;
  const guesses: Guess[] = [];
  const add = (title: string, by: string) => {
    const guess = {title: asTitle(title), artist: asArtist(by)};
    if (guess.title && !guesses.some((item) => item.title === guess.title && item.artist === guess.artist)) guesses.push(guess);
  };
  const text = strip(name);

  const quoted = [...text.matchAll(QUOTES)];
  for (const match of quoted.slice(0, 2)) {
    const before = segments(text.slice(0, match.index)).filter((part) => !/[》」』]/.test(part) && !isNoise(part));
    const after = segments(text.slice(match.index + match[0].length)).filter((part) => !/[《「『]/.test(part) && !isNoise(part));
    if (known) add(match[1], known);
    add(match[1], before.at(-1) ?? after[0] ?? "");
  }
  // The quoted part may name a game or a film instead of the song.
  const parts = segments(quoted.length ? tight(text.replace(QUOTES, " ")) || text : text);
  if (known) {
    const others = parts.filter((part) => artistKey(part) !== artistKey(known));
    for (const part of others.length ? others : parts) add(part, known);
  }
  if (parts.length > 1) {
    add(parts[1], parts[0]);
    add(parts[0], parts[1]);
    if (parts.length > 2) add(parts[2], parts[0]);
  } else if (!known && parts.length) {
    add(parts[0], "");
    const words = parts[0].split(" ");
    if (words.length === 2 && CJK.test(parts[0])) {
      add(words[1], words[0]);
      add(words[0], words[1]);
    }
  }
  return guesses;
}

/** The title carries more than the name of the song. */
export function isMessyTitle(title: string, artist = ""): boolean {
  const text = strip(title);
  if (text !== tight(title) || isNoise(title)) return true;
  if (/^[^《》]*《[^《》]+》[^《》]*$/.test(title) && title.replace(QUOTES, "").trim()) return true;
  const known = artist && artist !== "Unknown artist" ? artistKey(artist) : "";
  return Boolean(known) && title.split(DASH).length > 1 && title.split(DASH).some((part) => artistKey(part) === known);
}

/** The name without additions of video sites, for songs that no catalogue knows. */
export function tidyTitle(name: string): string {
  const text = strip(name);
  if (/《[^《》]+》/.test(text)) return tight(text.replace(/》.*$/, (tail) => {
    const words = tail.slice(1).split(/\s+/).filter((word) => word && !isNoise(word)).join(" ");
    // A site name after a dash goes with the words before it.
    return `》${isNoise(tail) ? words.replace(/(?:^|\s)[-–—|].*$/, "") : tail.slice(1)}`;
  }));
  return segments(text).join(" - ") || name;
}
