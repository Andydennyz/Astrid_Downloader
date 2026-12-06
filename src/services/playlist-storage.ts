import type { SavedPlaylist } from "@/lib/m3u-playlist.ts";

export const PLAYLIST_STORAGE_KEY = "mediadock.playlists.v1";
export const CHANNEL_FAVORITES_STORAGE_KEY = "mediadock.channel-favorites.v1";

function channelFavoriteKey(playlistId: string, channelUrl: string) {
  return JSON.stringify([playlistId, channelUrl]);
}

function loadChannelFavoriteOverrides(): Map<string, boolean> {
  if (typeof window === "undefined") return new Map();
  const raw = window.localStorage.getItem(CHANNEL_FAVORITES_STORAGE_KEY);
  if (raw === null) return new Map();

  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    throw new Error("Saved channel favorites are unreadable.");
  }
  if (
    typeof stored !== "object" ||
    stored === null ||
    Array.isArray(stored) ||
    !Object.entries(stored).every(([, value]) => typeof value === "boolean")
  ) {
    throw new Error("Saved channel favorites are invalid.");
  }
  return new Map(Object.entries(stored));
}

export function saveChannelFavorite(
  playlistId: string,
  channelUrl: string,
  isFavorite: boolean,
) {
  if (typeof window === "undefined") {
    throw new Error("Channel favorites can only be saved in a browser.");
  }
  const favorites = loadChannelFavoriteOverrides();
  favorites.set(channelFavoriteKey(playlistId, channelUrl), isFavorite);
  window.localStorage.setItem(
    CHANNEL_FAVORITES_STORAGE_KEY,
    JSON.stringify(Object.fromEntries(favorites)),
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlaylist(value: unknown): value is SavedPlaylist {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.sourceUrl === "string" &&
    (typeof value.thumbnailUrl === "string" || value.thumbnailUrl === null) &&
    typeof value.importedAt === "string" &&
    typeof value.isFavorite === "boolean" &&
    Array.isArray(value.channels) &&
    value.channels.every(
      (channel) =>
        isRecord(channel) &&
        typeof channel.id === "string" &&
        typeof channel.title === "string" &&
        typeof channel.url === "string" &&
        (typeof channel.logoUrl === "string" || channel.logoUrl === null) &&
        (typeof channel.group === "string" || channel.group === null) &&
        (channel.channelNumber === undefined ||
          typeof channel.channelNumber === "string" ||
          channel.channelNumber === null) &&
        (channel.isFavorite === undefined ||
          typeof channel.isFavorite === "boolean"),
    )
  );
}

export function loadPlaylists(): SavedPlaylist[] {
  if (typeof window === "undefined") return [];
  const favoriteOverrides = loadChannelFavoriteOverrides();
  const raw = window.localStorage.getItem(PLAYLIST_STORAGE_KEY);
  if (raw === null) return [];

  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    throw new Error(
      "Saved playlists are unreadable. Remove the corrupted playlist data and import again.",
    );
  }
  if (!Array.isArray(stored) || !stored.every(isPlaylist)) {
    throw new Error("Saved playlist data is invalid and could not be loaded.");
  }
  return stored.map((playlist) => ({
    ...playlist,
    channels: playlist.channels.map((channel) => ({
      ...channel,
      isFavorite:
        favoriteOverrides.get(channelFavoriteKey(playlist.id, channel.url)) ??
        channel.isFavorite ??
        false,
    })),
  }));
}

export function savePlaylists(playlists: SavedPlaylist[]) {
  if (typeof window === "undefined") {
    throw new Error("Playlists can only be saved in a browser.");
  }
  window.localStorage.setItem(PLAYLIST_STORAGE_KEY, JSON.stringify(playlists));
}
