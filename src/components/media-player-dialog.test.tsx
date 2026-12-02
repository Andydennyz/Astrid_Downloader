import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaQueueItem } from "@/services/types.ts";
import {
  clearAudioPlayerSession,
} from "@/components/media-player-session.ts";
import { dispatchAndroidBack } from "@/lib/back-navigation.ts";

const { openFile } = vi.hoisted(() => ({ openFile: vi.fn() }));

vi.mock("@/services/index.ts", () => ({
  getServices: () => ({ fileSystem: { openFile } }),
}));

import MediaPlayerDialog, {
  PersistentAudioPlayer,
} from "./media-player-dialog.tsx";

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
    clearAudioPlayerSession();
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
    clearAudioPlayerSession();
    vi.restoreAllMocks();
  });

  it("opens and switches to the next item in the audio queue", async () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue();
    render(
      <>
        <PersistentAudioPlayer />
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
        />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Next audio track" }));

    await waitFor(() =>
      expect(openFile).toHaveBeenCalledWith("audio-2", "second.mp3", undefined),
    );
    expect(await screen.findByText("Second track")).toBeVisible();
    const nextAudio = screen.getByLabelText("Second track");
    fireEvent.canPlay(nextAudio);
    expect(play).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Show audio queue" }));
    expect(
      screen.getByRole("button", { name: "Second track Artist" }),
    ).toHaveAttribute("aria-current", "true");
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
      <>
        <PersistentAudioPlayer />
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
        />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: "Next audio track" }));

    await waitFor(() =>
      expect(resolveQueueItem).toHaveBeenCalledWith(deviceQueue[1]),
    );
    expect(await screen.findByText("Local second track")).toBeVisible();
    expect(openFile).not.toHaveBeenCalled();
  });

  it("keeps audio mounted when its originating route unmounts", async () => {
    const source = {
      url: "webview:persistent-audio",
      title: "Persistent track",
      element: "audio" as const,
      isHls: false,
      playbackId: "persistent-audio",
    };
    const route = (visible: boolean) => (
      <>
        <PersistentAudioPlayer />
        {visible && (
          <MediaPlayerDialog source={source} onClose={vi.fn()} />
        )}
      </>
    );
    const { rerender } = render(route(true));
    const audio = await screen.findByLabelText("Persistent track");

    rerender(route(false));

    expect(screen.getByLabelText("Persistent track")).toBe(audio);
  });

  it("shows full artwork in the expanded player and keeps audio mounted in the dock", async () => {
    const source = {
      url: "webview:artwork-audio",
      title: "Artwork track",
      element: "audio" as const,
      isHls: false,
      playbackId: "artwork-audio",
      thumbnailUrl: "https://example.com/artwork.jpg",
    };
    render(
      <>
        <PersistentAudioPlayer />
        <MediaPlayerDialog
          source={source}
          audioQueue={queue}
          onClose={vi.fn()}
        />
      </>,
    );

    const audio = await screen.findByLabelText("Artwork track");
    expect(
      screen.getByRole("region", { name: "Playing Artwork track" }),
    ).toHaveClass("flex", "flex-col", "h-[100dvh]");
    const artwork = screen.getByRole("img", {
      name: "Artwork track artwork",
    });
    expect(artwork).toHaveAttribute("src", source.thumbnailUrl);
    expect(artwork).toHaveClass("object-contain");

    fireEvent.click(
      screen.getByRole("button", { name: "Show audio queue" }),
    );
    expect(screen.getByRole("region", { name: "Audio play queue" })).toBeVisible();

    let backHandled = false;
    act(() => {
      backHandled = dispatchAndroidBack();
    });
    expect(backHandled).toBe(true);
    expect(
      screen.queryByRole("region", { name: "Audio play queue" }),
    ).not.toBeInTheDocument();

    act(() => {
      backHandled = dispatchAndroidBack();
    });
    expect(backHandled).toBe(true);
    expect(screen.getByLabelText("Artwork track")).toBe(audio);
    fireEvent.click(
      screen.getByRole("button", { name: "Expand audio player" }),
    );
    expect(
      screen.getByRole("button", { name: "Minimize audio player" }),
    ).toBeVisible();
  });

  it("switches video playback to the audio player from media actions", async () => {
    render(
      <>
        <PersistentAudioPlayer />
        <MediaPlayerDialog
          source={{
            url: "webview:video",
            title: "Video with audio",
            element: "video",
            isHls: false,
            playbackId: "video-with-audio",
          }}
          onClose={vi.fn()}
        />
      </>,
    );

    fireEvent.click(screen.getByRole("button", { name: "More media actions" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Play as audio" }));

    expect(
      await screen.findByRole("heading", { name: "Video with audio" }),
    ).toBeVisible();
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
