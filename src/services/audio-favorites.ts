export const AUDIO_FAVORITES_KEY = "mediadock.audio-favorites.v1";
export const AUDIO_FAVORITES_EVENT = "mediadock:audio-favorites-changed";

export function loadAudioFavorites(): string[] {
  if (typeof window === "undefined") return [];
  const raw = window.localStorage.getItem(AUDIO_FAVORITES_KEY);
  if (raw === null) return [];

  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    throw new Error("Saved audio favorites are unreadable.");
  }
  if (!Array.isArray(stored) || !stored.every((item) => typeof item === "string")) {
    throw new Error("Saved audio favorites have an invalid format.");
  }
  return [...new Set(stored)];
}

export function saveAudioFavorites(favorites: string[]): void {
  if (typeof window === "undefined") {
    throw new Error("Audio favorites can only be saved in a browser.");
  }
  window.localStorage.setItem(AUDIO_FAVORITES_KEY, JSON.stringify([...new Set(favorites)]));
  window.dispatchEvent(new Event(AUDIO_FAVORITES_EVENT));
}

export function toggleAudioFavorite(itemId: string): string[] {
  if (!itemId) throw new Error("An audio item ID is required.");
  const favorites = loadAudioFavorites();
  const next = favorites.includes(itemId)
    ? favorites.filter((id) => id !== itemId)
    : [...favorites, itemId];
  saveAudioFavorites(next);
  return next;
}
