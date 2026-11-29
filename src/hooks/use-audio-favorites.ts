import { useCallback, useEffect, useState } from "react";
import {
  AUDIO_FAVORITES_EVENT,
  loadAudioFavorites,
  toggleAudioFavorite,
} from "@/services/audio-favorites.ts";

type AudioFavoriteState = {
  favorites: string[];
  error: string | null;
};

function readState(): AudioFavoriteState {
  try {
    return { favorites: loadAudioFavorites(), error: null };
  } catch (caughtError) {
    return {
      favorites: [],
      error:
        caughtError instanceof Error
          ? caughtError.message
          : "Could not load audio favorites.",
    };
  }
}

export function useAudioFavorites() {
  const [state, setState] = useState<AudioFavoriteState>(readState);

  const reload = useCallback(() => {
    setState(readState());
  }, []);

  useEffect(() => {
    window.addEventListener(AUDIO_FAVORITES_EVENT, reload);
    window.addEventListener("storage", reload);
    return () => {
      window.removeEventListener(AUDIO_FAVORITES_EVENT, reload);
      window.removeEventListener("storage", reload);
    };
  }, [reload]);

  const toggle = useCallback(
    (itemId: string) => {
      try {
        setState({ favorites: toggleAudioFavorite(itemId), error: null });
      } catch (caughtError) {
        setState((current) => ({
          ...current,
          error:
            caughtError instanceof Error
              ? caughtError.message
              : "Could not update audio favorites.",
        }));
      }
    },
    [],
  );

  return { ...state, toggle };
}
