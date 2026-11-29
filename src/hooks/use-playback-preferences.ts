import { useCallback, useEffect, useState } from "react";
import {
  DEFAULT_PLAYBACK_PREFERENCES,
  loadPlaybackPreferences,
  normalizePlaybackPreferences,
  PLAYBACK_PREFERENCES_EVENT,
  savePlaybackPreferences,
  type PlaybackPreferences,
} from "@/services/playback-preferences.ts";

type PlaybackPreferenceState = {
  preferences: PlaybackPreferences;
  ready: boolean;
  error: string | null;
};

function readState(): PlaybackPreferenceState {
  if (typeof window === "undefined") {
    return {
      preferences: DEFAULT_PLAYBACK_PREFERENCES,
      ready: false,
      error: null,
    };
  }
  try {
    return {
      preferences: loadPlaybackPreferences(),
      ready: true,
      error: null,
    };
  } catch (caughtError) {
    return {
      preferences: DEFAULT_PLAYBACK_PREFERENCES,
      ready: true,
      error:
        caughtError instanceof Error
          ? caughtError.message
          : "Could not read playback settings.",
    };
  }
}

export function usePlaybackPreferences() {
  const [state, setState] = useState(readState);

  const reload = useCallback(() => setState(readState()), []);

  useEffect(() => {
    const handleStorage = (event: StorageEvent) => {
      if (event.key === null || event.key.includes("playback-preferences")) {
        reload();
      }
    };
    window.addEventListener("storage", handleStorage);
    window.addEventListener(PLAYBACK_PREFERENCES_EVENT, reload);
    return () => {
      window.removeEventListener("storage", handleStorage);
      window.removeEventListener(PLAYBACK_PREFERENCES_EVENT, reload);
    };
  }, [reload]);

  const update = useCallback(
    (changes: Partial<PlaybackPreferences>) => {
      const next = normalizePlaybackPreferences({
        ...state.preferences,
        ...changes,
      });
      savePlaybackPreferences(next);
      setState({ preferences: next, ready: true, error: null });
    },
    [state.preferences],
  );

  return { ...state, update, reload };
}
