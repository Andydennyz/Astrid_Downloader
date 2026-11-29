import { beforeEach, describe, expect, it } from "vitest";
import {
  AUDIO_FAVORITES_KEY,
  loadAudioFavorites,
  toggleAudioFavorite,
} from "./audio-favorites.ts";

describe("audio favorites", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("adds and removes favorite track IDs", () => {
    expect(toggleAudioFavorite("track-1")).toEqual(["track-1"]);
    expect(toggleAudioFavorite("track-2")).toEqual(["track-1", "track-2"]);
    expect(toggleAudioFavorite("track-1")).toEqual(["track-2"]);
    expect(loadAudioFavorites()).toEqual(["track-2"]);
  });

  it("rejects malformed saved data rather than dropping favorites", () => {
    window.localStorage.setItem(AUDIO_FAVORITES_KEY, JSON.stringify([1]));
    expect(() => loadAudioFavorites()).toThrow(
      "Saved audio favorites have an invalid format.",
    );
  });
});
