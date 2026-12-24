import type {Track} from "../types";

/** Names that contain a separator but belong to one act. */
const SINGLE_ACTS = [
  "AC/DC", "Earth, Wind & Fire", "Tyler, The Creator", "Crosby, Stills, Nash & Young", "Crosby, Stills & Nash",
  "Emerson, Lake & Palmer", "Blood, Sweat & Tears", "Peter, Paul & Mary", "Peter, Paul and Mary", "Now, Now",
  "Simon & Garfunkel", "Mumford & Sons", "Hall & Oates", "Daryl Hall & John Oates",
];

// Alternate credits map to a single grouping key without rewriting the tag.
const aliases = new Map([
  ["hiroyukisawano", "sawanohiroyuki"], ["澤野弘之", "sawanohiroyuki"],
  ["知更鳥", "robin"], ["知更鸟", "robin"], ["周深", "zhoushen"],
  ["山本康太", "kohtayamamoto"], ["岡部啓一", "keiichiokabe"], ["当山みれい", "mirei"], ["當山みれい", "mirei"],
]);

/** Compares names regardless of case, spacing, punctuation and full-width forms. */
export function artistKey(name: string): string {
  const folded = name.normalize("NFKC").toLowerCase().replace(/\[[^\]]*\]/g, "");
  const key = folded.replace(/[\s.\-_'’·•・]+/g, "") || folded.trim();
  return aliases.get(key) ?? key;
}

const singleActs = new Map(SINGLE_ACTS.map((name) => [artistKey(name), name]));
const singlePattern = new RegExp(
  SINGLE_ACTS.map((name) => name.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")).sort((a, b) => b.length - a.length).join("|"),
  "gi",
);
const CERTAIN = /\s*[/;、，]\s*|,\s+|\s*[([]?\b(?:feat\.?|ft\.?|featuring)\s+/i;
/** These also occur inside band names, so they only separate when one side is a known artist. */
const POSSIBLE = /\s+(?:&|×|x|and|with)\s+/i;

const clean = (name: string) => {
  const text = name.trim();
  return text.includes("(") ? text : text.replace(/\)+$/, "").trim();
};

function certainParts(credit: string): string[] {
  const kept: string[] = [];
  const masked = credit.replace(singlePattern, (name) => `\u0001${kept.push(name) - 1}\u0001`);
  return masked.split(CERTAIN)
    .map((part) => clean(part.replace(/\u0001(\d+)\u0001/g, (_, index: string) => kept[Number(index)])))
    .filter(Boolean);
}

/** The artists named in a credit such as "HOYO-MiX/Robin & Chevy". */
export function splitCredit(credit: string, known: ReadonlySet<string> = new Set()): string[] {
  const names = certainParts(credit).flatMap((part) => {
    if (singleActs.has(artistKey(part))) return [part];
    const parts = part.split(POSSIBLE).map(clean).filter(Boolean);
    return parts.length > 1 && parts.some((name) => known.has(artistKey(name))) ? parts : [part];
  });
  const seen = new Set<string>();
  return names.filter((name) => {
    const key = artistKey(name);
    return !seen.has(key) && Boolean(seen.add(key));
  });
}

export type ArtistGroup = {key: string; name: string; tracks: Track[]};

/** One group per artist; a song with several artists appears under each of them. */
export function groupByArtist(tracks: readonly Track[]): ArtistGroup[] {
  const known = new Set<string>();
  for (const track of tracks) {
    for (const part of certainParts(track.artist)) if (!POSSIBLE.test(part)) known.add(artistKey(part));
  }
  const groups = new Map<string, {spellings: Map<string, number>; tracks: Track[]}>();
  for (const track of tracks) {
    const names = splitCredit(track.artist, known);
    for (const name of names.length ? names : ["Unknown artist"]) {
      const key = artistKey(name);
      let group = groups.get(key);
      if (!group) groups.set(key, group = {spellings: new Map(), tracks: []});
      group.tracks.push(track);
      group.spellings.set(name, (group.spellings.get(name) ?? 0) + 1);
    }
  }
  return [...groups].map(([key, {spellings, tracks: songs}]) => ({
    key,
    name: [...spellings].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0][0],
    tracks: songs,
  }));
}
