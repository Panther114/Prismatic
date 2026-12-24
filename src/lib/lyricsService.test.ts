import {beforeEach, describe, expect, it, vi} from "vitest";
import type {Track} from "../types";

const search = vi.hoisted(() => vi.fn());
vi.mock("../api", () => ({api: {lyrics: {search}}}));
const {findLyrics} = await import("./lyricsService");

const release = {id: 1, trackName: "下一站 Beyond This Station", artistName: "小林未郁/HOYO-MiX", duration: 229, syncedLyrics: "[00:10.00]一\n[00:20.00]二"};
const track = (title: string) => ({id: "a", title, artist: "Unknown artist", album: "", duration: 228.2}) as Track;

describe("lyrics of a song named after a video", () => {
  beforeEach(() => search.mockReset());

  it("searches with the title inside the name", async () => {
    search.mockImplementation(async (title: string) => ({lrclib: title === release.trackName ? [release] : [], netease: [], complete: true}));
    const {lyrics} = await findLyrics(track("小林未郁 x HOYO-MiX《下一站 Beyond This Station》中英双语歌词纯享版 - 听清"));
    expect(search.mock.calls[0].slice(0, 2)).toEqual([release.trackName, "小林未郁"]);
    expect(lyrics?.lines.map((line) => line.text)).toEqual(["一", "二"]);
  });

  it("asks once for an ordinary title", async () => {
    search.mockResolvedValue({lrclib: [], netease: [], complete: true});
    expect((await findLyrics(track("Blue Harbor"))).lyrics).toBeNull();
    expect(search).toHaveBeenCalledTimes(1);
  });
});
