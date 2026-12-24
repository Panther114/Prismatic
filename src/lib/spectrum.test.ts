import {describe, expect, it} from "vitest";
import {follow, SPECTRUM_BINS, toBands} from "./spectrum";

describe("spectrum", () => {
  it("stays at zero for digital silence", () => {
    const silent = new Float32Array(2048).fill(-Infinity);
    expect([...toBands(silent, 48_000 / 4096, new Float32Array(SPECTRUM_BINS))].every((value) => value === 0)).toBe(true);
  });

  it("never leaves the valid range when a frame arrives early", () => {
    const levels = new Float32Array([0, 0.5, 1]);
    follow(levels, new Float32Array([0.4, 0, 0]), -0.004);
    for (let i = 0; i < 20; i += 1) follow(levels, new Float32Array(3), 0.016);
    expect([...levels].every((value) => value >= 0 && value <= 1.2)).toBe(true);
  });
});
