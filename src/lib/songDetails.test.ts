import {describe, expect, it, vi} from "vitest";
import type {Track} from "../types";
import {chooseHit, findDetails, needsDetails, normalizeHit, type DetailsLookup, type SongHit} from "./songDetails";
import {guessSongs, isMessyTitle, tidyTitle} from "./songNames";

const VIDEO = "小林未郁 x HOYO-MiX《下一站 Beyond This Station》中英双语歌词纯享版 - 听清";
const hit = (change: Partial<SongHit> = {}): SongHit => ({
  source: "NetEase", title: "Blue Harbor", aliases: [], artist: "Mira Vale", album: "Tides", duration: 200, url: "https://p1.music.126.net/a.jpg", ...change,
});
const track = (name: string, lookup: Partial<DetailsLookup> = {}, change: Partial<Track> = {}) => ({
  id: "a", title: name, artist: "Unknown artist", album: "", duration: 200,
  lookup: {name, tagged: false, corrected: false, artistMissing: true, albumMissing: true, coverMissing: true, retryAt: 0, ...lookup}, ...change,
}) as Track;
const answering = (...hits: SongHit[]) => vi.fn(async () => ({hits, complete: true}));

describe("names of files and videos", () => {
  it.each([
    [VIDEO, "下一站 Beyond This Station", "小林未郁, HOYO-MiX"],
    ["01. Mira Vale - Blue Harbor (Official Video) [dQw4w9WgXcQ].mp3", "Blue Harbor", "Mira Vale"],
    ["Mira_Vale_-_Blue_Harbor", "Blue Harbor", "Mira Vale"],
    ["YOASOBI「アイドル」Official Music Video", "アイドル", "YOASOBI"],
    ["周杰伦-晴天", "晴天", "周杰伦"],
    ["T-ara - Roly-Poly", "Roly-Poly", "T-ara"],
    ["7 Years", "7 Years", ""],
  ])("reads %s", (name, title, artist) => {
    expect(guessSongs(name)[0]).toEqual({title, artist});
  });

  it("also tries the reverse order", () => {
    expect(guessSongs("Video Games - Lana Del Rey")).toContainEqual({title: "Video Games", artist: "Lana Del Rey"});
  });

  it("tells messy titles from ordinary ones", () => {
    for (const title of [VIDEO, "Blue Harbor (Official Audio)", "Blue Harbor [MV]"]) expect(isMessyTitle(title), title).toBe(true);
    expect(isMessyTitle("Mira Vale - Blue Harbor", "Mira Vale")).toBe(true);
    for (const title of ["Video Games", "Blue Harbor (Live, 2015)", "Main Theme (Piano Edit)", "If I Can (Instrumental)", "ただ声一つ", "Cross†Over", "Weight of the World (English Version)"]) {
      expect(isMessyTitle(title, "Someone"), title).toBe(false);
    }
  });

  it("tidies a name that no catalogue knows and keeps version marks", () => {
    expect(tidyTitle(VIDEO)).toBe("小林未郁 x HOYO-MiX《下一站 Beyond This Station》");
    expect(tidyTitle("周深《大鱼》现场 高清")).toBe("周深《大鱼》现场");
    expect(tidyTitle("Blue Harbor")).toBe("Blue Harbor");
  });
});

describe("choosing a release", () => {
  const guess = {title: "Blue Harbor", artist: "Mira Vale"};

  it("rejects other artists, versions and covers", () => {
    for (const change of [{artist: "Unrelated Band"}, {title: "Blue Harbor (Live)"}, {title: "Blue Harbor（伴奏）"}, {album: "翻唱集"}]) {
      expect(chooseHit("Mira Vale - Blue Harbor", guess, 200, [hit(change)]), JSON.stringify(change)).toBeNull();
    }
    expect(chooseHit("Mira Vale - Blue Harbor (Live)", {...guess, title: "Blue Harbor (Live)"}, 200, [hit()])).toBeNull();
  });

  it("accepts a video with an intro when title and artist agree", () => {
    expect(chooseHit("Mira Vale - Blue Harbor", guess, 215, [hit()])).toMatchObject({album: "Tides"});
  });

  it("needs more evidence for a title without an artist", () => {
    const alone = {title: "Harbor", artist: ""};
    const one = hit({title: "Harbor"});
    expect(chooseHit("Harbor", alone, 200, [one])).toBeNull();
    expect(chooseHit("Harbor", alone, 200, [one, hit({title: "Harbor", source: "Apple Music"})])).not.toBeNull();
    expect(chooseHit("Harbor", alone, 200, [one, hit({title: "Harbor", source: "Apple Music", artist: "Other Band"})])).toBeNull();
    expect(chooseHit("Harbor", alone, 190, [one, hit({title: "Harbor", source: "Apple Music"})])).toBeNull();
  });

  it("moves featured artists to the artist field", () => {
    expect(normalizeHit(hit({title: "Blue Harbor (feat. A & Mira Vale)", album: "Blue Harbor - Single"})))
      .toMatchObject({title: "Blue Harbor", artist: "Mira Vale, A", album: "Blue Harbor"});
  });
});

describe("details of a song", () => {
  it("takes every value from the release", async () => {
    const release = hit({title: "下一站 Beyond This Station", artist: "小林未郁, HOYO-MiX", album: "神说要有笑", duration: 229});
    const cover = hit({title: "下一站 Beyond This Station", artist: "小酒", duration: 228.5});
    const search = answering(cover, release);
    const result = await findDetails(track(VIDEO, {}, {duration: 228.2}), search);
    expect(result).toEqual({
      matched: true, complete: true,
      found: {title: release.title, artist: release.artist, album: release.album, coverUrl: release.url},
    });
    expect(search).toHaveBeenCalledWith("下一站 Beyond This Station", "小林未郁");
  });

  it("finds the artist hint in the file name after the title was edited", async () => {
    const release = hit({title: "下一站 Beyond This Station", artist: "小林未郁, HOYO-MiX", duration: 229});
    const cover = hit({title: "下一站 Beyond This Station", artist: "小酒", duration: 228.5});
    const song = track(VIDEO, {corrected: true, coverMissing: false}, {title: "下一站 Beyond This Station", duration: 228.2});
    expect((await findDetails(song, answering(cover, release))).found).toEqual({artist: release.artist, album: "Tides"});
  });

  it("only fills gaps and keeps an ordinary tagged title", async () => {
    const song = track("Blue Harbour", {tagged: true, artistMissing: false, coverMissing: false}, {artist: "Mira Vale"});
    expect((await findDetails(song, answering(hit()))).found).toEqual({album: "Tides"});
  });

  it("never takes an artist from the name, and tidies the title at most", async () => {
    expect(await findDetails(track("Mira Vale - Blue Harbor (Official Video)"), answering())).toEqual({
      matched: false, complete: true, found: {title: "Mira Vale - Blue Harbor"},
    });
  });

  it("keeps the language of the name", async () => {
    const result = await findDetails(track("Mira Vale - Blue Harbor"), answering(hit({title: "蓝色港湾", aliases: ["Blue Harbor"]})));
    expect(result.found.title).toBe("Blue Harbor");
  });

  it("looks up only what is needed and not too often", () => {
    const complete = {artistMissing: false, albumMissing: false, coverMissing: false};
    expect(needsDetails(track("Song"))).toBe(true);
    expect(needsDetails(track("Song", {retryAt: Date.now() + 1000}))).toBe(false);
    expect(needsDetails(track("Song", {...complete, tagged: true}))).toBe(false);
    expect(needsDetails(track("Song (Official Video)", {...complete, tagged: true}))).toBe(true);
    expect(needsDetails(track("Song (Official Video)", {...complete, tagged: true, corrected: true}))).toBe(false);
    expect(needsDetails({...track("Song"), external: true})).toBe(false);
  });
});
