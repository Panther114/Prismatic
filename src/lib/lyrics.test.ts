import {describe, expect, it} from "vitest";
import {
  CONFIDENT, fromNetease, isOtherCut, lineAt, matchScore, parseLrc, parseLyricsfile, parseLyricsText, parseYrc, songKey, toCandidates, toRows, usefulness,
  withoutTiming, type LyricsCandidate,
} from "./lyrics";

const song = {title: "Blue Harbor", artist: "Mira Vale", album: "Tides", duration: 200};
const candidate = (change: Partial<LyricsCandidate> = {}): LyricsCandidate => ({
  key: "x", source: "NetEase", id: 1, title: "Blue Harbor", aliases: [], artist: "Mira Vale", album: "", duration: 200, score: 0, ...change,
});
const score = (change: Partial<LyricsCandidate>, wanted = song) => matchScore(wanted, candidate(change));

describe("LRC", () => {
  it("expands repeated stamps, applies the offset and drops credits", () => {
    const lines = parseLrc("[ti:Blue]\n[offset:500]\n[00:00.00] 作词 : Someone\n[00:01.00]Producer: X\n[00:10.50][00:30.5]first\n[00:20]second\n[00:25.00]\n");
    expect(lines.map((line) => [line.start, line.end, line.text])).toEqual([[10, 19.5, "first"], [19.5, 24.5, "second"], [30, 38, "first"]]);
  });

  it("keeps sung lines that contain a colon", () => {
    expect(parseLrc("[00:01.00]She said: hello\n[00:03.00]10:30 again")).toHaveLength(2);
  });

  it("drops credits in two languages and placeholders", () => {
    const lines = parseLrc("[00:01.00]编曲 Arranger : A\n[00:02.00]人声录音棚 Vocal Recording Studio：B\n[00:03.00]/\n[00:04.00]出品 Produced by：C\n[00:05.00]铺设坐标 Let's go\n[00:06.00]Oh~");
    expect(lines.map((line) => line.text)).toEqual(["铺设坐标 Let's go", "Oh~"]);
  });

  it("reads word marks", () => {
    const [line] = parseLrc("[00:10.00]<00:10.00>deep <00:10.80>water<00:11.50>\n[00:14.00]next");
    expect(line.text).toBe("deep water");
    expect(line.words).toEqual([{text: "deep ", start: 10, end: 10.8}, {text: "water", start: 10.8, end: 11.5}]);
  });

  it("falls back to plain text and recognizes instrumentals", () => {
    const plain = parseLyricsText("one\n\n\ntwo\n", "Embedded");
    expect(plain).toMatchObject({synced: false});
    expect(plain?.lines.map((line) => line.text)).toEqual(["one", "", "two"]);
    expect(parseLyricsText("[00:00.00]纯音乐，请欣赏", "NetEase")).toMatchObject({instrumental: true, lines: []});
    expect(parseLyricsText("  \n", "File")).toBeNull();
  });
});

describe("word timing", () => {
  it("reads NetEase lines, including brackets inside the text", () => {
    const [line] = parseYrc("[0,500](0,500,0)作曲 : X\n[8000,2000](8000,500,0)Oh (8500,900,0)(oh)");
    expect(line).toMatchObject({text: "Oh (oh)", start: 8, end: 10});
    expect(line.words).toHaveLength(2);
  });

  it("reads LRCLIB documents", () => {
    const lines = parseLyricsfile([
      "version: '1.0'", "metadata:", "  title: Blue", "lines:", "- text: it's deep", "  start_ms: 1000", "  end_ms: 3000", "  words:",
      "  - text: 'it''s '", "    start_ms: 1000", "  - text: deep", "    start_ms: 2000", "- text: \"a \\\"b\\\"\"", "  start_ms: 4000", "  end_ms: 5000", "plain: |", "  - text: no",
    ].join("\n"));
    expect(lines).toEqual([
      {text: "it's deep", start: 1, end: 3, words: [{text: "it's ", start: 1, end: 2}, {text: "deep", start: 2, end: 3}]},
      {text: "a \"b\"", start: 4, end: 5},
    ]);
  });

  it("combines words, translation and pronunciation", () => {
    const lyrics = fromNetease({
      lrc: {lyric: "[00:01.00]a b\n[00:03.00]c d"},
      yrc: {lyric: "[1100,1500](1100,700,0)a (1800,800,0)b\n[3100,900](3100,400,0)c (3500,500,0)d"},
      tlyric: {lyric: "[00:01.00]A B\n[00:03.00]c d"},
      ytlrc: {lyric: "[00:01.10]A B"},
      romalrc: {lyric: "[00:03.00]see dee"},
    });
    expect(lyrics).toMatchObject({synced: true, lines: [{translation: "A B"}, {romanized: "see dee"}]});
    expect(lyrics && usefulness(lyrics)).toBeGreaterThan(6);
    expect(fromNetease({nolyric: true})).toMatchObject({instrumental: true});
  });
});

describe("matching", () => {
  it("accepts the same recording under other spellings", () => {
    expect(score({title: "BLUE HARBOR", artist: "Mira Vale, Someone"})).toBeGreaterThan(0.95);
    expect(score({title: "蓝色港湾 Blue Harbor"})).toBeGreaterThanOrEqual(CONFIDENT);
    expect(score({title: "蓝色港湾", aliases: ["Blue Harbor"]})).toBeGreaterThanOrEqual(CONFIDENT);
    expect(score({artist: "米拉"})).toBeGreaterThanOrEqual(CONFIDENT);
    expect(score({title: "使一颗心免于哀伤"}, {...song, title: "使一顆心免於哀傷"})).toBeGreaterThanOrEqual(CONFIDENT);
  });

  it("rejects other songs, artists, versions and lengths", () => {
    for (const change of [
      {title: "Red Harbor Lights"}, {artist: "Unrelated Band"}, {title: "Blue Harbor (Live)"}, {title: "Blue Harbor (Remix)"},
      {title: "Blue Harbor (伴奏)"}, {duration: 212}, {artist: "米拉", duration: 203},
    ]) expect(score(change), JSON.stringify(change)).toBeLessThan(CONFIDENT);
  });

  it("uses the words, not the timing, of a longer cut", () => {
    const longer = candidate({duration: 212});
    longer.score = matchScore(song, longer);
    expect(isOtherCut(song, longer)).toBe(true);
    const live = candidate({duration: 212, title: "Blue Harbor (Live)"});
    live.score = matchScore(song, live);
    expect(isOtherCut(song, live)).toBe(false);
    expect(withoutTiming({source: "LRCLIB", synced: true, lines: parseLrc("[00:05.00]a")})).toEqual({source: "LRCLIB", synced: false, lines: [{text: "a", start: 0, end: 0}]});
  });

  it("orders results of both services and survives missing answers", () => {
    const found = toCandidates(song, {
      lrclib: [{id: 1, trackName: "Blue Harbor", artistName: "Other", duration: 90, syncedLyrics: "[00:01.00]a"}, {id: 2, trackName: "Blue Harbor"}],
      netease: [{id: 3, name: "Blue Harbor", ar: [{name: "Mira Vale"}], dt: 200_100}],
    });
    expect(found.map((item) => item.key)).toEqual(["netease-3", "lrclib-1"]);
    expect(toCandidates(song, {lrclib: null, netease: null})).toEqual([]);
    expect(songKey(song)).toBe("Blue Harbor|Mira Vale|200");
  });
});

describe("display", () => {
  it("finds the current line", () => {
    const lines = [{start: 2}, {start: 5}, {start: 9}];
    expect([0, 2, 4.9, 5, 60].map((time) => lineAt(lines, time))).toEqual([-1, 0, 0, 1, 2]);
  });

  it("marks long passages without singing", () => {
    const rows = toRows({source: "LRCLIB", synced: true, lines: [
      {text: "a", start: 12, end: 14, words: [{text: "a", start: 12, end: 14}]}, {text: "b", start: 30, end: 32}, {text: "c", start: 32, end: 34},
    ]});
    expect(rows.map((row) => (row.break ? [row.start, row.end] : row.text))).toEqual([[0, 12], "a", [14, 30], "b", "c"]);
  });
});
