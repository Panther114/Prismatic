import {describe, expect, it} from "vitest";
import type {Track} from "../types";
import {groupByArtist, splitCredit} from "./artists";

const song = (id: string, artist: string) => ({id, artist}) as Track;

describe("artist credits", () => {
  it("splits unambiguous separators and featured artists", () => {
    expect(splitCredit("HOYO-MiX/茶理理/TetraCalyx")).toEqual(["HOYO-MiX", "茶理理", "TetraCalyx"]);
    expect(splitCredit("Aimer, Chelly")).toEqual(["Aimer", "Chelly"]);
    expect(splitCredit("Maroon 5 (feat. Wiz Khalifa)")).toEqual(["Maroon 5", "Wiz Khalifa"]);
  });

  it("keeps acts whose name contains a separator", () => {
    expect(splitCredit("AC/DC")).toEqual(["AC/DC"]);
    expect(splitCredit("AC/DC; Queen")).toEqual(["AC/DC", "Queen"]);
    expect(splitCredit("Earth, Wind & Fire")).toEqual(["Earth, Wind & Fire"]);
    expect(splitCredit("Kruder & Dorfmeister")).toEqual(["Kruder & Dorfmeister"]);
  });

  it("splits an ampersand when one side is a known artist", () => {
    const groups = groupByArtist([song("1", "HOYO-MiX"), song("2", "HOYO-MiX & Robin & Chevy")]);
    expect(groups.map(({name, tracks}) => [name, tracks.length])).toEqual([["HOYO-MiX", 2], ["Robin", 1], ["Chevy", 1]]);
  });

  it("recognizes localized credits without changing the source tags", () => {
    const tracks = ["Robin", "知更鳥", "Hiroyuki Sawano", "SawanoHiroyuki[nZk]", "澤野弘之"].map((name, i) => song(String(i), name));
    expect(groupByArtist(tracks).map(group => group.tracks.length)).toEqual([2, 3]);
    expect(tracks[1].artist).toBe("知更鳥");
  });

  it("merges spellings of the same name", () => {
    const groups = groupByArtist([song("1", "xi"), song("2", "XI"), song("3", "xi"), song("4", "Sawano Hiroyuki"), song("5", "SawanoHiroyuki[nZk]")]);
    expect(groups.map(({name, tracks}) => [name, tracks.length])).toEqual([["xi", 3], ["Sawano Hiroyuki", 2]]);
  });
});
