import { describe, expect, it } from "vitest";
import {
  correctPlaybackDrift,
  predictPosition,
  shouldRejectStaleSequence,
} from "./sync.ts";

describe("Projector synchronization", () => {
  it("predicts an authoritative playing position", () => {
    expect(predictPosition({
      position: 100,
      playing: true,
      playbackRate: 1,
      serverTimestamp: 1000,
    }, 3000)).toBe(102);
  });

  it("does not predict movement while paused", () => {
    expect(predictPosition({
      position: 42,
      playing: false,
      playbackRate: 1,
      serverTimestamp: 1000,
    }, 9000)).toBe(42);
  });

  it("selects no correction for small drift", () => {
    expect(correctPlaybackDrift(100.1, {
      position: 100,
      playing: true,
      playbackRate: 1,
      serverTimestamp: Date.now(),
    }, Date.now())).toBe("none");
  });

  it("uses rate correction for moderate drift", () => {
    expect(correctPlaybackDrift(106, {
      position: 100,
      playing: true,
      playbackRate: 1,
      serverTimestamp: 0,
    }, 2000)).toBe("seek");
  });

  it("rejects stale or duplicate sequences", () => {
    expect(shouldRejectStaleSequence(8, 8)).toBe(true);
    expect(shouldRejectStaleSequence(8, 7)).toBe(true);
    expect(shouldRejectStaleSequence(8, 9)).toBe(false);
  });
});
