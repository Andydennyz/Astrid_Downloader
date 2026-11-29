import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaQueueItem } from "@/services/types.ts";

const { openFile } = vi.hoisted(() => ({ openFile: vi.fn() }));

vi.mock("@/services/index.ts", () => ({
  getServices: () => ({ fileSystem: { openFile } }),
}));

import MediaPlayerDialog from "./media-player-dialog.tsx";

const queue = [
  {
    id: "audio-1",
    kind: "audio" as const,
    filename: "first.mp3",
    title: "First track",
    creator: "Artist",
    thumbnailUrl: "",
    extension: "mp3" as const,
    qualityLabel: "320 kbps",
    durationSec: 60,
    sizeBytes: 100,
    downloadedAt: "2026-01-01T00:00:00.000Z",
    filePath: "",
    sourceUrl: "https://example.com/first",
    platform: "other" as const,
  },
  {
    id: "audio-2",
    kind: "audio" as const,
    filename: "second.mp3",
    title: "Second track",
    creator: "Artist",
    thumbnailUrl: "",
    extension: "mp3" as const,
    qualityLabel: "320 kbps",
    durationSec: 60,
    sizeBytes: 100,
    downloadedAt: "2026-01-01T00:00:00.000Z",
    filePath: "",
    sourceUrl: "https://example.com/second",
    platform: "other" as const,
  },
];

const videoQueue = [
  {
    ...queue[0],
    id: "video-1",
    kind: "video" as const,
    filename: "first.mp4",
    title: "First video",
    extension: "mp4" as const,
    sourceUrl: "https://example.com/first-video",
  },
  {
    ...queue[1],
    id: "video-2",
    kind: "video" as const,
    filename: "second.mp4",
    title: "Next video",
    extension: "mp4" as const,
    sourceUrl: "https://example.com/next-video",
  },
];

describe("MediaPlayerDialog audio queue", () => {
  beforeEach(() => {
    window.localStorage.clear();
    openFile.mockClear();
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
    openFile.mockResolvedValue({
      url: "blob:second-track",
      title: "second.mp3",
      element: "audio",
      isHls: false,
      isObjectUrl: true,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("opens and switches to the next item in the audio queue", async () => {
    render(
      <MediaPlayerDialog
        source={{
          url: "blob:first-track",
          title: "first.mp3",
          element: "audio",
          isHls: false,
          isObjectUrl: true,
          playbackId: "audio-1",
        }}
        audioQueue={queue}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Next audio track" }));

    await waitFor(() =>
      expect(openFile).toHaveBeenCalledWith("audio-2", "second.mp3", undefined),
    );
    expect(
      await screen.findByRole("heading", { name: "Second track" }),
    ).toBeVisible();
    expect(
      screen.getByRole("combobox", { name: "Audio play queue" }),
    ).toHaveValue("audio-2");
  });

  it("uses a custom resolver for device-media queue items", async () => {
    const deviceQueue = [
      {
        id: "device-audio-1",
        kind: "audio" as const,
        filename: "local-first.mp3",
        title: "Local first track",
        creator: "Device artist",
        thumbnailUrl: "",
      },
      {
        id: "device-audio-2",
        kind: "audio" as const,
        filename: "local-second.mp3",
        title: "Local second track",
        creator: "Device artist",
        thumbnailUrl: "",
      },
    ];
    const resolveQueueItem = vi.fn((item: MediaQueueItem) => ({
      url: `webview:${item.id}`,
      title: item.filename,
      element: item.kind,
      isHls: false,
      playbackId: item.id,
      creator: item.creator,
      thumbnailUrl: item.thumbnailUrl,
    }));

    render(
      <MediaPlayerDialog
        source={{
          url: "webview:device-audio-1",
          title: "Local first track",
          element: "audio",
          isHls: false,
          playbackId: "device-audio-1",
        }}
        audioQueue={deviceQueue}
        resolveQueueItem={resolveQueueItem}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Next audio track" }));

    await waitFor(() =>
      expect(resolveQueueItem).toHaveBeenCalledWith(deviceQueue[1]),
    );
    expect(
      await screen.findByRole("heading", { name: "Local second track" }),
    ).toBeVisible();
    expect(openFile).not.toHaveBeenCalled();
  });

  it("switches video playback to the audio player from media actions", async () => {
    render(
      <MediaPlayerDialog
        source={{
          url: "webview:video",
          title: "Video with audio",
          element: "video",
          isHls: false,
          playbackId: "video-with-audio",
        }}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "More media actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Play as audio" }));

    expect(await screen.findByText("Audio track")).toBeVisible();
  });

  it("starts a selected video from the in-player list automatically", async () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue();
    openFile.mockResolvedValue({
      url: "blob:next-video",
      title: "second.mp4",
      element: "video",
      isHls: false,
      isObjectUrl: true,
    });
    render(
      <MediaPlayerDialog
        source={{
          url: "blob:first-video",
          title: "First video",
          element: "video",
          isHls: false,
          isObjectUrl: true,
          playbackId: "video-1",
        }}
        videoQueue={videoQueue}
        onClose={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open video list" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Next video" }));

    await waitFor(() =>
      expect(openFile).toHaveBeenCalledWith("video-2", "second.mp4", undefined),
    );
    const nextVideo = await screen.findByLabelText("Next video", {
      selector: "video",
    });
    fireEvent(nextVideo, new Event("canplay"));

    expect(nextVideo).toHaveAttribute("autoplay");
    expect(play).toHaveBeenCalledOnce();
    expect(screen.getByText("Now playing: Next video")).toBeVisible();
  });
});
