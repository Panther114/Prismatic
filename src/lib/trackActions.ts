import {createContext, useContext, type MouseEvent} from "react";
import type {Track} from "../types";

export type TrackMenuOptions = {
  /** Plays the song within the list the menu was opened from. */
  play?: () => void;
  /** Open with the list of playlists unfolded. */
  playlists?: boolean;
};

/** Track-level actions available from any list, cover, or player surface. */
export type TrackActions = {
  /** Full menu for one or more tracks. */
  openTrackMenu(ids: string[], event: MouseEvent, options?: TrackMenuOptions): void;
  /** Artwork menu for a right-clicked cover. */
  openCoverMenu(track: Track, event: MouseEvent): void;
  editDetails(ids: string[]): void;
  editCover(track: Track, mode?: "search" | "crop"): void;
  /** Show all songs of an artist or album in the library. */
  openCollection(kind: "artist" | "album", name: string): void;
  /** Artwork search/editing needs the desktop backend. */
  canEditCovers: boolean;
};

export const TrackActionsContext = createContext<TrackActions | null>(null);

export const useTrackActions = () => useContext(TrackActionsContext);
