import {createValueStore} from "./valueStore";

const store = createValueStore(0);

/** Playback position in seconds, updated about four times a second. */
export const timeStore = {
  get: store.get,
  set: (next: number) => store.set(Number.isFinite(next) ? next : 0),
};

export const useCurrentTime = store.useValue;
