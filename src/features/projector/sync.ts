import type { PlaybackState } from "./types.ts";

export type DriftThresholds = {
  smallSeconds: number;
  moderateSeconds: number;
};

export const DEFAULT_DRIFT_THRESHOLDS: DriftThresholds = {
  smallSeconds: 0.35,
  moderateSeconds: 1.5,
};

export function estimateClockOffset(localTimestamp: number, serverTimestamp: number): number {
  return serverTimestamp - localTimestamp;
}

export function predictPosition(state: PlaybackState, now: number): number {
  if (!state.playing) return state.position;
  const elapsed = Math.max(0, now - state.serverTimestamp) / 1000;
  return state.position + elapsed * state.playbackRate;
}

export function correctPlaybackDrift(
  currentPosition: number,
  authoritative: PlaybackState,
  now: number,
  thresholds = DEFAULT_DRIFT_THRESHOLDS,
): "none" | "rate" | "seek" {
  const expected = predictPosition(authoritative, now);
  const drift = Math.abs(currentPosition - expected);
  if (drift < thresholds.smallSeconds) return "none";
  if (drift < thresholds.moderateSeconds) return "rate";
  return "seek";
}

export function shouldRejectStaleSequence(lastSequence: number, nextSequence: number): boolean {
  return nextSequence <= lastSequence;
}
