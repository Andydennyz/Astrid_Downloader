import { beforeEach, describe, expect, it } from "vitest";
import type { SavedPlaylist } from "@/lib/m3u-playlist.ts";
import {
  CHANNEL_FAVORITES_STORAGE_KEY,
  loadPlaylists,
  PLAYLIST_STORAGE_KEY,
  saveChannelFavorite,
  savePlaylists,
} from "./playlist-storage.ts";

const playlist: SavedPlaylist = {
  id: "playlist-1",
  title: "News",
  sourceUrl: "https://example.com/news.m3u",
  thumbnailUrl: null,
  importedAt: "2026-11-25T00:00:00.000Z",
  isFavorite: true,
  channels: [
    {
      id: "channel-1",
      title: "News One",
      url: "https://example.com/news.m3u8",
      logoUrl: null,
      group: null,
      channelNumber: "12",
      isFavorite: true,
    },
  ],
};

describe("playlist storage", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("saves and reloads playlist metadata, artwork, channels, and favorites", () => {
    savePlaylists([playlist]);
    expect(loadPlaylists()).toEqual([playlist]);
  });

  it("reports corrupted saved data instead of silently discarding it", () => {
    window.localStorage.setItem(PLAYLIST_STORAGE_KEY, "{");
    expect(() => loadPlaylists()).toThrow("Saved playlists are unreadable");
  });

  it("adds a default channel favorite flag to playlists saved by older versions", () => {
    const legacyPlaylist = {
      ...playlist,
      channels: [{ ...playlist.channels[0] }],
    };
    delete legacyPlaylist.channels[0].isFavorite;
    delete legacyPlaylist.channels[0].channelNumber;
    window.localStorage.setItem(
      PLAYLIST_STORAGE_KEY,
      JSON.stringify([legacyPlaylist]),
    );

    expect(loadPlaylists()[0]?.channels[0]?.isFavorite).toBe(false);
  });

  it("persists channel favorites separately and lets explicit removal override legacy data", () => {
    savePlaylists([playlist]);
    saveChannelFavorite(playlist.id, playlist.channels[0]!.url, false);

    expect(loadPlaylists()[0]?.channels[0]?.isFavorite).toBe(false);
    expect(
      JSON.parse(
        window.localStorage.getItem(CHANNEL_FAVORITES_STORAGE_KEY) ?? "{}",
      ),
    ).toEqual({ '["playlist-1","https://example.com/news.m3u8"]': false });

    saveChannelFavorite(playlist.id, playlist.channels[0]!.url, true);
    expect(loadPlaylists()[0]?.channels[0]?.isFavorite).toBe(true);
  });
});
