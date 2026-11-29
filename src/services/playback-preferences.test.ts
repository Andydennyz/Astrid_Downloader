import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PLAYBACK_PREFERENCES,
  getPlaybackPositionKey,
  loadPlaybackPosition,
  loadPlaybackPreferences,
  PLAYBACK_PREFERENCES_KEY,
  savePlaybackPosition,
  savePlaybackPreferences,
  clearPlaybackPosition,
} from "./playback-preferences.ts";

describe("playback preferences", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("uses safe defaults when no preferences have been saved", () => {
    expect(loadPlaybackPreferences()).toEqual(DEFAULT_PLAYBACK_PREFERENCES);
  });

  it("bounds saved audio controls and ignores invalid preference values", () => {
    window.localStorage.setItem(
      PLAYBACK_PREFERENCES_KEY,
      JSON.stringify({
        volumeGestures: false,
        repeatMode: "invalid",
        doubleTapSeekSeconds: 120,
        audioDelayMs: -900,
        audioBoostPercent: 250,
      }),
    );

    expect(loadPlaybackPreferences()).toMatchObject({
      volumeGestures: false,
      repeatMode: "off",
      doubleTapSeekSeconds: 60,
      audioDelayMs: -500,
      audioBoostPercent: 200,
    });
  });

  it("persists preferences and playback positions", () => {
    const preferences = {
      ...DEFAULT_PLAYBACK_PREFERENCES,
      resumePlayback: false,
      repeatMode: "one" as const,
      shufflePlayback: true,
      audioBoostPercent: 150,
    };
    savePlaybackPreferences(preferences);

    const positionKey = getPlaybackPositionKey({
      playbackId: "library-item-1",
      url: "blob:temporary-url",
    });
    expect(positionKey).toBe("media:library-item-1");
    if (!positionKey)
      throw new Error("Expected a stable playback position key.");
    savePlaybackPosition(positionKey, 42.5);

    expect(loadPlaybackPreferences()).toEqual(preferences);
    expect(loadPlaybackPosition(positionKey)).toBe(42.5);

    clearPlaybackPosition(positionKey);
    expect(loadPlaybackPosition(positionKey)).toBeNull();
  });

  it("does not persist temporary object URLs without a stable media ID", () => {
    expect(getPlaybackPositionKey({ url: "blob:temporary-url" })).toBeNull();
    const urlKey = getPlaybackPositionKey({
      url: "https://cdn.example/video.mp4",
    });
    expect(urlKey).toMatch(/^url:[\da-z]+-[\da-z]+$/);
    expect(urlKey).not.toContain("cdn.example");
  });
});
