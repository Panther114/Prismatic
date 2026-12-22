import {describe, expect, it} from "vitest";
import type {Playlist} from "../types";
import {findFavorites} from "./favorites";

const list = (id: string, kind?: Playlist["kind"]): Playlist => ({
  id, kind, name: "Favorites", trackIds: [], createdAt: "", updatedAt: "",
});

describe("favorites identity", () => {
  it("ignores a newly created ordinary playlist with the same name", () => {
    expect(findFavorites([list("custom", "regular")])).toBeUndefined();
  });

  it("recognizes legacy lists and prefers the explicit marker after renaming", () => {
    const legacy = list("old");
    const marked = {...list("marked", "favorites"), name: "Liked songs"};
    expect(findFavorites([list("custom", "regular"), legacy])).toBe(legacy);
    expect(findFavorites([legacy, marked])).toBe(marked);
  });
});
