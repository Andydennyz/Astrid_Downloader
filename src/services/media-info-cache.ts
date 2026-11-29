import type { MediaInfo } from "./types.ts";

const MAX_CACHED_MEDIA_INFO = 50;
const cache = new Map<string, MediaInfo>();

export function cacheMediaInfo(info: MediaInfo): void {
  if (!info.sourceUrl) return;
  cache.delete(info.sourceUrl);
  cache.set(info.sourceUrl, info);
  while (cache.size > MAX_CACHED_MEDIA_INFO) {
    const oldestUrl = cache.keys().next().value;
    if (oldestUrl) cache.delete(oldestUrl);
  }
}

export function getCachedMediaInfo(sourceUrl: string): MediaInfo | null {
  return cache.get(sourceUrl) ?? null;
}

export function clearMediaInfoCache(): void {
  cache.clear();
}
