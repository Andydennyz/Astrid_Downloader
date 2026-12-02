import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";

export type NativeMediaAction =
  | "play"
  | "pause"
  | "stop"
  | "previous"
  | "next"
  | "seekTo";

export type NativeMediaActionEvent = {
  action: NativeMediaAction;
  positionSeconds: number;
};

type PlaybackNotification = {
  title: string;
  artist?: string;
  artworkUrl?: string;
  positionSeconds: number;
  durationSeconds: number;
  isPlaying: boolean;
  canSkipPrevious: boolean;
  canSkipNext: boolean;
};

type MediaDockBackgroundPlaybackPlugin = {
  updatePlayback(options: PlaybackNotification): Promise<void>;
  stopPlayback(): Promise<void>;
  addListener(
    eventName: "mediaAction",
    listener: (event: NativeMediaActionEvent) => void,
  ): Promise<PluginListenerHandle>;
};

const NativePlayback = registerPlugin<MediaDockBackgroundPlaybackPlugin>(
  "MediaDockBackgroundPlayback",
);

export function updateNativePlayback(options: PlaybackNotification) {
  return NativePlayback.updatePlayback(options);
}

export function stopNativePlayback() {
  return NativePlayback.stopPlayback();
}

export function addNativePlaybackListener(
  listener: (event: NativeMediaActionEvent) => void,
) {
  return NativePlayback.addListener("mediaAction", listener);
}
