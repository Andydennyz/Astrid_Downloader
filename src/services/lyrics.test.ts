import { afterEach, describe, expect, it, vi } from "vitest";
import { searchTrackLyrics } from "./lyrics.ts";

describe("searchTrackLyrics", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("requests matching lyrics and prefers the first result with lyrics", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify([
          { trackName: "Track", plainLyrics: " " },
          {
            trackName: "Track",
            plainLyrics: "First line",
            syncedLyrics: "[00:01.00]First line",
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    await expect(searchTrackLyrics(" Track ", " Artist ")).resolves.toEqual({
      plainLyrics: "First line",
      syncedLyrics: "[00:01.00]First line",
    });
    expect(fetch).toHaveBeenCalledWith(
      "https://lrclib.net/api/search?track_name=Track&artist_name=Artist",
      expect.objectContaining({ headers: { Accept: "application/json" } }),
    );
  });

  it("returns null when no matching result includes lyrics", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify([{ trackName: "Instrumental" }]), {
        status: 200,
      }),
    );

    await expect(searchTrackLyrics("Instrumental", "")).resolves.toBeNull();
  });
});
