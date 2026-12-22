import type {Playlist} from "../types";

/**
 * Favorites is an ordinary playlist marked with `kind`, so it appears in the
 * sidebar, in archives and in backups like any other. The name is only a label:
 * a second playlist may also be called "Favorites".
 */
export const FAVORITES_NAME = "Favorites";

export function findFavorites(playlists: Playlist[]): Playlist | undefined {
  return playlists.find((playlist) => playlist.kind === "favorites")
    // Lists saved before 2.4 carry no marker.
    ?? playlists.find((playlist) => !playlist.kind && playlist.name === FAVORITES_NAME);
}

export function favoriteIdSet(playlists: Playlist[]): Set<string> {
  return new Set(findFavorites(playlists)?.trackIds ?? []);
}

/** Toggle membership; new favorites go to the top so the latest heart is first. */
export function toggleFavoriteIds(ids: string[], trackId: string): string[] {
  return ids.includes(trackId) ? ids.filter((id) => id !== trackId) : [trackId, ...ids];
}

/** Mixed selections favorite everything; a selection of only favorites clears them. */
export function applyFavorites(current: string[], ids: string[]): string[] {
  if (ids.every((id) => current.includes(id))) return current.filter((id) => !ids.includes(id));
  return ids.filter((id) => !current.includes(id)).reduce(toggleFavoriteIds, current);
}
