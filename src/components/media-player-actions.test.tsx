import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaInfo } from "@/services/types.ts";
import {
  clearMediaInfoCache,
  getCachedMediaInfo,
} from "@/services/media-info-cache.ts";
import { MEDIA_PLAYLISTS_KEY } from "@/services/media-playlist-storage.ts";

const { analyze } = vi.hoisted(() => ({ analyze: vi.fn() }));
const { shareMediaSource } = vi.hoisted(() => ({ shareMediaSource: vi.fn() }));

vi.mock("@/services/index.ts", () => ({
  getServices: () => ({ media: { analyze } }),
}));
vi.mock("@/services/device-media.ts", () => ({ shareMediaSource }));

import MediaPlayerActions from "./media-player-actions.tsx";

const info: MediaInfo = {
  id: "media-1",
  sourceUrl: "https://example.com/watch?v=1",
  platform: "youtube",
  title: "Analyzed video",
  creator: "Media creator",
  durationSec: 130,
  thumbnailUrl: "https://example.com/thumbnail.jpg",
  uploadedAt: "2026-01-01T00:00:00.000Z",
  viewCount: 1234,
  description: "Full analyzed description",
  formats: [
    {
      formatId: "18",
      kind: "muxed",
      container: "mp4",
      height: 720,
      videoCodec: "h264",
      audioCodec: "aac",
      bitrateKbps: 1200,
    },
  ],
};

const source = {
  url: "https://cdn.example/video.mp4",
  sourceUrl: info.sourceUrl,
  title: "Saved video",
  playbackId: "library-item-1",
  element: "video" as const,
  isHls: false,
};

describe("MediaPlayerActions", () => {
  beforeEach(() => {
    window.localStorage.clear();
    clearMediaInfoCache();
    analyze.mockReset().mockResolvedValue(info);
    shareMediaSource.mockReset().mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
  });

  it("shows analyzer details and reuses the cached analysis", async () => {
    const first = render(<MediaPlayerActions source={source} />);
    fireEvent.click(screen.getByRole("button", { name: "More media actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Video info" }));

    expect(await screen.findByText("Full analyzed description")).toBeVisible();
    expect(screen.getByText("MUXED · MP4 · 720p")).toBeVisible();
    expect(analyze).toHaveBeenCalledWith(info.sourceUrl);
    expect(getCachedMediaInfo(info.sourceUrl)).toEqual(info);

    first.unmount();
    render(<MediaPlayerActions source={source} />);
    fireEvent.click(screen.getByRole("button", { name: "More media actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Video info" }));
    expect(await screen.findByText("Full analyzed description")).toBeVisible();
    expect(analyze).toHaveBeenCalledTimes(1);
  });

  it("creates and updates playlist membership for the current media", async () => {
    render(<MediaPlayerActions source={source} />);
    fireEvent.click(screen.getByRole("button", { name: "More media actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Save to playlist" }));
    fireEvent.change(
      screen.getByRole("textbox", { name: "New media playlist name" }),
      {
        target: { value: "Road trip" },
      },
    );
    fireEvent.click(screen.getByRole("button", { name: "Create" }));

    const stored = JSON.parse(
      window.localStorage.getItem(MEDIA_PLAYLISTS_KEY) ?? "[]",
    ) as Array<{ title: string; mediaIds: string[] }>;
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({
      title: "Road trip",
      mediaIds: ["library-item-1"],
    });

    const checkbox = await screen.findByRole("checkbox");
    expect(checkbox).toBeChecked();
    fireEvent.click(checkbox);
    await waitFor(() => {
      const updated = JSON.parse(
        window.localStorage.getItem(MEDIA_PLAYLISTS_KEY) ?? "[]",
      ) as Array<{ mediaIds: string[] }>;
      expect(updated[0]?.mediaIds).toEqual([]);
    });
  });

  it("offers play-as-audio only when a playback surface can switch the source", () => {
    const onPlayAsAudio = vi.fn();
    render(
      <MediaPlayerActions source={source} onPlayAsAudio={onPlayAsAudio} />,
    );

    fireEvent.click(screen.getByRole("button", { name: "More media actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Play as audio" }));

    expect(onPlayAsAudio).toHaveBeenCalledOnce();
  });

  it("offers sharing for the currently playing media", async () => {
    render(<MediaPlayerActions source={source} />);

    fireEvent.click(screen.getByRole("button", { name: "More media actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Share media" }));

    await waitFor(() => {
      expect(shareMediaSource).toHaveBeenCalledWith(source);
    });
  });

  it("shows available local file details when analyzer data is unavailable", async () => {
    render(
      <MediaPlayerActions
        source={{
          ...source,
          sourceUrl: undefined,
          localFileDetails: {
            filename: "phone-video.mp4",
            mimeType: "video/mp4",
            durationSec: 90,
            sizeBytes: 2048,
          },
        }}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "More media actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Video info" }));

    expect(await screen.findByText("phone-video.mp4")).toBeVisible();
    expect(screen.getByText("video/mp4")).toBeVisible();
    expect(
      screen.getByText("File details provided by the device media library."),
    ).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(analyze).not.toHaveBeenCalled();
  });
});
