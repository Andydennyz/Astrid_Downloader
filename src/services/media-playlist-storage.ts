export type SavedMediaPlaylist = {
  id: string;
  title: string;
  mediaIds: string[];
  createdAt: string;
};

export const MEDIA_PLAYLISTS_KEY = "mediadock.media-playlists.v1";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMediaPlaylist(value: unknown): value is SavedMediaPlaylist {
  return (
    isRecord(value) &&
    typeof value.id === "string" &&
    typeof value.title === "string" &&
    typeof value.createdAt === "string" &&
    Array.isArray(value.mediaIds) &&
    value.mediaIds.every((mediaId) => typeof mediaId === "string")
  );
}

export function loadMediaPlaylists(): SavedMediaPlaylist[] {
  if (typeof window === "undefined") return [];
  const raw = window.localStorage.getItem(MEDIA_PLAYLISTS_KEY);
  if (raw === null) return [];

  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    throw new Error("Saved media playlists are unreadable.");
  }
  if (!Array.isArray(stored) || !stored.every(isMediaPlaylist)) {
    throw new Error("Saved media playlists have an invalid format.");
  }
  return stored;
}

export function saveMediaPlaylists(playlists: SavedMediaPlaylist[]): void {
  if (typeof window === "undefined") {
    throw new Error("Media playlists can only be saved in a browser.");
  }
  window.localStorage.setItem(MEDIA_PLAYLISTS_KEY, JSON.stringify(playlists));
}
