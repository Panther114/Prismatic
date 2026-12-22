import {createValueStore} from "./valueStore";

/** Gain reduction of the limiter in dB (0 when it is idle). */
export const limiterStore = createValueStore(0);
