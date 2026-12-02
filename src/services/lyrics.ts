export type TrackLyrics = {
  plainLyrics: string | null;
  syncedLyrics: string | null;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readLyrics(value: unknown): TrackLyrics | null {
  if (!isRecord(value)) return null;
  const plainLyrics =
    typeof value.plainLyrics === "string" && value.plainLyrics.trim()
      ? value.plainLyrics.trim()
      : null;
  const syncedLyrics =
    typeof value.syncedLyrics === "string" && value.syncedLyrics.trim()
      ? value.syncedLyrics.trim()
      : null;
  return plainLyrics || syncedLyrics ? { plainLyrics, syncedLyrics } : null;
}

export async function searchTrackLyrics(
  title: string,
  artist: string,
  signal?: AbortSignal,
): Promise<TrackLyrics | null> {
  if (!title.trim()) throw new Error("A song title is required to search lyrics.");

  const parameters = new URLSearchParams({ track_name: title.trim() });
  if (artist.trim()) parameters.set("artist_name", artist.trim());

  const response = await fetch(
    `https://lrclib.net/api/search?${parameters.toString()}`,
    {
      headers: { Accept: "application/json" },
      signal,
    },
  );
  if (!response.ok) {
    throw new Error(`The lyrics service returned HTTP ${response.status}.`);
  }

  const results: unknown = await response.json();
  if (!Array.isArray(results)) {
    throw new Error("The lyrics service returned an invalid response.");
  }
  for (const result of results) {
    const lyrics = readLyrics(result);
    if (lyrics) return lyrics;
  }
  return null;
}
