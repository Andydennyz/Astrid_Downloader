export type RepeatMode = "off" | "one" | "all";

export type PlaybackPreferences = {
  resumePlayback: boolean;
  repeatMode: RepeatMode;
  shufflePlayback: boolean;
  volumeGestures: boolean;
  brightnessGestures: boolean;
  swipeToSeek: boolean;
  twoFingerZoom: boolean;
  doubleTapToSeek: boolean;
  doubleTapSeekSeconds: number;
  audioDelayMs: number;
  audioBoostPercent: number;
};

export const PLAYBACK_PREFERENCES_KEY = "mediadock.playback-preferences.v1";
export const PLAYBACK_POSITIONS_KEY = "mediadock.playback-positions.v1";
export const PLAYBACK_PREFERENCES_EVENT =
  "mediadock:playback-preferences-changed";

export const DEFAULT_PLAYBACK_PREFERENCES: PlaybackPreferences = {
  resumePlayback: true,
  repeatMode: "off",
  shufflePlayback: false,
  volumeGestures: true,
  brightnessGestures: true,
  swipeToSeek: true,
  twoFingerZoom: true,
  doubleTapToSeek: true,
  doubleTapSeekSeconds: 10,
  audioDelayMs: 0,
  audioBoostPercent: 100,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedNumber(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(maximum, Math.max(minimum, value));
}

export function normalizePlaybackPreferences(
  value: unknown,
): PlaybackPreferences {
  const stored = isRecord(value) ? value : {};
  return {
    resumePlayback:
      typeof stored.resumePlayback === "boolean"
        ? stored.resumePlayback
        : DEFAULT_PLAYBACK_PREFERENCES.resumePlayback,
    repeatMode:
      stored.repeatMode === "one" || stored.repeatMode === "all"
        ? stored.repeatMode
        : "off",
    shufflePlayback:
      typeof stored.shufflePlayback === "boolean"
        ? stored.shufflePlayback
        : DEFAULT_PLAYBACK_PREFERENCES.shufflePlayback,
    volumeGestures:
      typeof stored.volumeGestures === "boolean"
        ? stored.volumeGestures
        : DEFAULT_PLAYBACK_PREFERENCES.volumeGestures,
    brightnessGestures:
      typeof stored.brightnessGestures === "boolean"
        ? stored.brightnessGestures
        : DEFAULT_PLAYBACK_PREFERENCES.brightnessGestures,
    swipeToSeek:
      typeof stored.swipeToSeek === "boolean"
        ? stored.swipeToSeek
        : DEFAULT_PLAYBACK_PREFERENCES.swipeToSeek,
    twoFingerZoom:
      typeof stored.twoFingerZoom === "boolean"
        ? stored.twoFingerZoom
        : DEFAULT_PLAYBACK_PREFERENCES.twoFingerZoom,
    doubleTapToSeek:
      typeof stored.doubleTapToSeek === "boolean"
        ? stored.doubleTapToSeek
        : DEFAULT_PLAYBACK_PREFERENCES.doubleTapToSeek,
    doubleTapSeekSeconds: boundedNumber(
      stored.doubleTapSeekSeconds,
      DEFAULT_PLAYBACK_PREFERENCES.doubleTapSeekSeconds,
      1,
      60,
    ),
    audioDelayMs: boundedNumber(stored.audioDelayMs, 0, -500, 500),
    audioBoostPercent: boundedNumber(stored.audioBoostPercent, 100, 100, 200),
  };
}

export function loadPlaybackPreferences(): PlaybackPreferences {
  if (typeof window === "undefined") return DEFAULT_PLAYBACK_PREFERENCES;
  const raw = window.localStorage.getItem(PLAYBACK_PREFERENCES_KEY);
  if (!raw) return DEFAULT_PLAYBACK_PREFERENCES;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Saved playback settings are unreadable.");
  }
  if (!isRecord(parsed)) {
    throw new Error("Saved playback settings have an invalid format.");
  }
  return normalizePlaybackPreferences(parsed);
}

export function savePlaybackPreferences(
  preferences: PlaybackPreferences,
): void {
  if (typeof window === "undefined") {
    throw new Error("Playback settings can only be saved in a browser.");
  }
  const normalized = normalizePlaybackPreferences(preferences);
  window.localStorage.setItem(
    PLAYBACK_PREFERENCES_KEY,
    JSON.stringify(normalized),
  );
  window.dispatchEvent(new Event(PLAYBACK_PREFERENCES_EVENT));
}

function readPlaybackPositions(): Record<string, number> {
  if (typeof window === "undefined") return {};
  const raw = window.localStorage.getItem(PLAYBACK_POSITIONS_KEY);
  if (!raw) return {};

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Saved playback positions are unreadable.");
  }
  if (!isRecord(parsed)) {
    throw new Error("Saved playback positions have an invalid format.");
  }

  const positions: Record<string, number> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
      positions[key] = value;
    }
  }
  return positions;
}

export function loadPlaybackPosition(key: string): number | null {
  if (!key || typeof window === "undefined") return null;
  return readPlaybackPositions()[key] ?? null;
}

export function savePlaybackPosition(key: string, seconds: number): void {
  if (!key || typeof window === "undefined") return;
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new Error("Playback position must be a non-negative number.");
  }

  const positions = readPlaybackPositions();
  positions[key] = seconds;
  const keys = Object.keys(positions);
  while (keys.length > 100) {
    const oldest = keys.shift();
    if (oldest) delete positions[oldest];
  }
  window.localStorage.setItem(
    PLAYBACK_POSITIONS_KEY,
    JSON.stringify(positions),
  );
}

export function clearPlaybackPosition(key: string): void {
  if (!key || typeof window === "undefined") return;
  const positions = readPlaybackPositions();
  delete positions[key];
  window.localStorage.setItem(
    PLAYBACK_POSITIONS_KEY,
    JSON.stringify(positions),
  );
}

export function getPlaybackPositionKey(source: {
  playbackId?: string;
  url: string;
}): string | null {
  if (source.playbackId) return `media:${source.playbackId}`;
  if (source.url.startsWith("blob:")) return null;
  let firstHash = 2166136261;
  let secondHash = 5381;
  for (let index = 0; index < source.url.length; index += 1) {
    const character = source.url.charCodeAt(index);
    firstHash = Math.imul(firstHash ^ character, 16777619);
    secondHash = Math.imul(secondHash, 33) ^ character;
  }
  return `url:${(firstHash >>> 0).toString(36)}-${(secondHash >>> 0).toString(36)}`;
}
