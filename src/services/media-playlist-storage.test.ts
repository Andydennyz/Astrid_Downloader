import { beforeEach, describe, expect, it } from "vitest";
import {
  loadMediaPlaylists,
  MEDIA_PLAYLISTS_KEY,
  saveMediaPlaylists,
} from "./media-playlist-storage.ts";

describe("media playlist storage", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("persists media playlist titles and track membership", () => {
    const playlists = [
      {
        id: "playlist-1",
        title: "Road trip",
        mediaIds: ["media-1", "media-2"],
        createdAt: "2026-11-26T00:00:00.000Z",
      },
    ];

    saveMediaPlaylists(playlists);

    expect(loadMediaPlaylists()).toEqual(playlists);
  });

  it("surfaces corrupted or invalid saved playlists", () => {
    window.localStorage.setItem(MEDIA_PLAYLISTS_KEY, "{");
    expect(() => loadMediaPlaylists()).toThrow(
      "Saved media playlists are unreadable.",
    );

    window.localStorage.setItem(
      MEDIA_PLAYLISTS_KEY,
      JSON.stringify([{ id: "broken", mediaIds: [1] }]),
    );
    expect(() => loadMediaPlaylists()).toThrow(
      "Saved media playlists have an invalid format.",
    );
  });
});
