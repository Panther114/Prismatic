import {describe, expect, it} from "vitest";
import type {Track, TrackQuality} from "../types";
import {sortTracks} from "./LibraryView";
import {equivalentBitrate, qualityDescription} from "../lib/quality";

const quality = (score: number, cutoffHz: number, grade: TrackQuality["grade"]): TrackQuality => ({
  score, grade, cutoffHz, loudness: -12, peakDb: -0.5,
});

const track = (id: string, values: Partial<Track> = {}): Track => ({
  id,
  sourceId: id,
  fileName: `${id}.mp3`,
  relativePath: `${id}.mp3`,
  folder: "",
  mediaUrl: "",
  coverUrl: "/music-note.svg",

  title: id,
  artist: "Artist",
  album: "Album",
  duration: 100,
  bitrate: 320,
  format: "mp3",
  ...values,
});

describe("library table sorting", () => {
  it("sorts text columns in both directions without mutating the input", () => {
    const tracks = [track("Bravo"), track("alpha"), track("Charlie")];
    expect(sortTracks(tracks, "title").map(({title}) => title)).toEqual(["alpha", "Bravo", "Charlie"]);
    expect(sortTracks(tracks, "title", "desc").map(({title}) => title)).toEqual(["Charlie", "Bravo", "alpha"]);
    expect(tracks.map(({title}) => title)).toEqual(["Bravo", "alpha", "Charlie"]);
  });

  it("sorts by measured quality score and keeps unmeasured tracks last", () => {
    const tracks = [
      track("unmeasured", {quality: null}),
      track("full", {quality: quality(100, 0, "excellent")}),
      track("fake320", {quality: quality(34, 15_800, "low")}),
    ];
    expect(sortTracks(tracks, "quality").map(({id}) => id)).toEqual(["fake320", "full", "unmeasured"]);
    expect(sortTracks(tracks, "quality", "desc").map(({id}) => id)).toEqual(["full", "fake320", "unmeasured"]);
  });
});

describe("quality description", () => {
  it("explains the score with the measured bandwidth", () => {
    expect(qualityDescription(quality(34, 15_800, "low"))).toBe(
      "Low quality · 34/100\nAudio stops at 15.8 kHz, as in a 128 kbps source.",
    );
    expect(qualityDescription(quality(100, 0, "excellent"))).toContain("No encoder cut-off");
  });

  it("maps encoder cut-offs to the usual MP3 bitrates", () => {
    expect(equivalentBitrate(20_200)).toBe("320 kbps");
    expect(equivalentBitrate(19_600)).toBe("256 kbps");
    expect(equivalentBitrate(17_100)).toBe("160 kbps");
    expect(equivalentBitrate(14_000)).toBe("below 128 kbps");
  });
});
