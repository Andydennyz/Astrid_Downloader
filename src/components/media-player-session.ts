import type {
  MediaPlaybackSource,
  MediaQueueItem,
} from "@/services/types.ts";

export type AudioPlayerSession = {
  source: MediaPlaybackSource;
  audioQueue?: MediaQueueItem[];
  videoQueue?: MediaQueueItem[];
  resolveQueueItem?: (
    item: MediaQueueItem,
  ) => Promise<MediaPlaybackSource | null> | MediaPlaybackSource | null;
};

let activeSession: AudioPlayerSession | null = null;
const listeners = new Set<() => void>();

export function getAudioPlayerSession() {
  return activeSession;
}

export function subscribeToAudioPlayerSession(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function setAudioPlayerSession(session: AudioPlayerSession) {
  activeSession = session;
  for (const listener of listeners) listener();
}

export function clearAudioPlayerSession() {
  activeSession = null;
  for (const listener of listeners) listener();
}
