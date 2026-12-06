import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Capacitor } from "@capacitor/core";
import type { NativeMediaActionEvent } from "@/services/native-background-playback.ts";

const nativePlayback = vi.hoisted(() => ({
  addListener: vi.fn(),
  update: vi.fn(),
  stop: vi.fn(),
  getVolume: vi.fn(),
  setVolume: vi.fn(),
  listener: null as ((event: NativeMediaActionEvent) => void) | null,
}));

const hlsEngine = vi.hoisted(() => ({
  destroy: vi.fn(),
  handlers: new Map<string, (...args: unknown[]) => void>(),
  isSupported: vi.fn(() => true),
  loadSource: vi.fn(),
}));

vi.mock("@/services/native-background-playback.ts", () => ({
  addNativePlaybackListener: nativePlayback.addListener,
  getNativeMediaVolume: nativePlayback.getVolume,
  setNativeMediaVolume: nativePlayback.setVolume,
  updateNativePlayback: nativePlayback.update,
  stopNativePlayback: nativePlayback.stop,
}));

vi.mock("hls.js", () => {
  const events = {
    MEDIA_ATTACHED: "mediaAttached",
    ERROR: "error",
  };
  class MockHls {
    static Events = events;
    static isSupported = hlsEngine.isSupported;

    on(event: string, handler: (...args: unknown[]) => void) {
      hlsEngine.handlers.set(event, handler);
    }

    attachMedia() {
      hlsEngine.handlers.get(events.MEDIA_ATTACHED)?.();
    }

    loadSource = hlsEngine.loadSource;
    destroy = hlsEngine.destroy;
  }

  return { default: MockHls };
});

import MediaPlayer from "./media-player.tsx";
import {
  DEFAULT_PLAYBACK_PREFERENCES,
  loadPlaybackPosition,
  PLAYBACK_PREFERENCES_KEY,
  savePlaybackPosition,
} from "@/services/playback-preferences.ts";

const source = {
  url: "https://cdn.example/video.mp4",
  title: "Test video",
  isHls: false,
  element: "video" as const,
  playbackId: "library-item-1",
};

const audioSource = {
  url: "blob:audio-track",
  title: "Test audio",
  isHls: false,
  element: "audio" as const,
  playbackId: "audio-track-1",
};

const hlsVideoSource = {
  ...source,
  url: "https://cdn.example/live.m3u8",
  isHls: true,
};

function stageFor(video: HTMLVideoElement): HTMLElement {
  const stage = video.parentElement;
  if (!stage) throw new Error("Expected the video player stage.");
  Object.defineProperty(stage, "getBoundingClientRect", {
    configurable: true,
    value: () =>
      ({
        left: 0,
        top: 0,
        right: 300,
        bottom: 200,
        width: 300,
        height: 200,
      }) as DOMRect,
  });
  return stage;
}

describe("MediaPlayer resume playback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    hlsEngine.handlers.clear();
    hlsEngine.isSupported.mockReturnValue(true);
    window.localStorage.clear();
    nativePlayback.listener = null;
    nativePlayback.update.mockResolvedValue(undefined);
    nativePlayback.stop.mockResolvedValue(undefined);
    nativePlayback.getVolume.mockResolvedValue({ volume: 1 });
    nativePlayback.setVolume.mockImplementation(async (volume: number) => ({
      volume,
    }));
    nativePlayback.addListener.mockImplementation(
      (listener: (event: NativeMediaActionEvent) => void) => {
        nativePlayback.listener = listener;
        return Promise.resolve({
          remove: vi.fn().mockResolvedValue(undefined),
        });
      },
    );
    vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(() => {});
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("restores the saved position for a stable media ID", () => {
    savePlaybackPosition("media:library-item-1", 42);
    render(<MediaPlayer source={source} />);
    const video = screen.getByLabelText("Test video") as HTMLVideoElement;
    Object.defineProperty(video, "duration", {
      configurable: true,
      value: 120,
    });

    fireEvent.loadedMetadata(video);

    expect(video.currentTime).toBe(42);
  });

  it("does not restore a position when resume playback is disabled", () => {
    window.localStorage.setItem(
      PLAYBACK_PREFERENCES_KEY,
      JSON.stringify({
        ...DEFAULT_PLAYBACK_PREFERENCES,
        resumePlayback: false,
      }),
    );
    savePlaybackPosition("media:library-item-1", 42);
    render(<MediaPlayer source={source} />);
    const video = screen.getByLabelText("Test video") as HTMLVideoElement;
    Object.defineProperty(video, "duration", {
      configurable: true,
      value: 120,
    });

    fireEvent.loadedMetadata(video);

    expect(video.currentTime).toBe(0);
    expect(loadPlaybackPosition("media:library-item-1")).toBe(42);
  });

  it("saves the current position when playback is paused", () => {
    render(<MediaPlayer source={source} />);
    const video = screen.getByLabelText("Test video") as HTMLVideoElement;
    Object.defineProperty(video, "duration", {
      configurable: true,
      value: 120,
    });
    video.currentTime = 27;

    fireEvent.pause(video);

    expect(loadPlaybackPosition("media:library-item-1")).toBe(27);
  });

  it("clears the resume point after a video completes", () => {
    savePlaybackPosition("media:library-item-1", 42);
    render(<MediaPlayer source={source} />);

    fireEvent.ended(screen.getByLabelText("Test video"));

    expect(loadPlaybackPosition("media:library-item-1")).toBeNull();
  });

  it("provides aspect-ratio controls and a clear orientation fallback", () => {
    render(<MediaPlayer source={source} />);
    const video = screen.getByLabelText("Test video") as HTMLVideoElement;

    expect(video.controls).toBe(false);
    expect(video).toHaveAttribute("autoplay");
    fireEvent.click(
      screen.getByRole("button", {
        name: "Video display mode: Fit screen",
      }),
    );
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Full screen" }));
    expect(video.style.objectFit).toBe("cover");

    fireEvent.click(
      screen.getByRole("button", { name: "Rotate screen and lock landscape" }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Screen orientation locking is not supported",
    );
  });

  it("renders the new video-first layout while retaining gesture and utility controls", () => {
    render(
      <MediaPlayer
        source={{ ...source, creator: "Test creator" }}
        onClosePlayer={vi.fn()}
      />,
    );

    expect(screen.getByRole("heading", { name: "Test video" })).toBeVisible();
    expect(screen.getByText("Test creator")).toBeVisible();
    expect(screen.getByRole("button", { name: "Play video" })).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Previous video" }),
    ).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next video" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Repeat mode: off" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Close video player" }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Video display mode: Fit screen" }),
    ).toBeVisible();
    expect(
      screen.getByRole("slider", { name: "Seek video" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("slider", { name: "Video volume" }),
    ).toBeInTheDocument();

    expect(screen.queryByText("Up next")).toBeNull();
    expect(screen.queryByText("Details")).toBeNull();
    expect(screen.queryByText("Queue")).toBeNull();
    expect(screen.getByRole("slider", { name: "Video volume" })).toBeVisible();
  });

  it("shows a connecting state, then confirms availability when playback starts", () => {
    render(<MediaPlayer source={hlsVideoSource} />);
    const video = screen.getByLabelText("Test video") as HTMLVideoElement;

    expect(screen.getByRole("status")).toHaveTextContent(
      "Connecting to Test video",
    );
    fireEvent.playing(video);
    expect(screen.getByText("Available")).toBeInTheDocument();
    expect(screen.queryByText("Connecting to Test video...")).toBeNull();
  });

  it("shows an unavailable state with a retry action after a stream error", () => {
    render(<MediaPlayer source={hlsVideoSource} />);
    const video = screen.getByLabelText("Test video") as HTMLVideoElement;

    fireEvent.error(video);
    expect(screen.getByRole("status")).toHaveTextContent("Channel unavailable");
    fireEvent.click(screen.getByRole("button", { name: "Retry channel" }));
    expect(screen.getByRole("status")).toHaveTextContent(
      "Connecting to Test video",
    );
  });

  it("shows channel information and exposes the channel favorite action", () => {
    const toggleFavorite = vi.fn();
    render(
      <MediaPlayer
        source={{
          ...hlsVideoSource,
          channelGroup: "News",
          channelNumber: "10010",
        }}
        channelNumber="10010"
        onToggleChannelFavorite={toggleFavorite}
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Channel information" }),
    );
    expect(screen.getByText("Channel: 10010")).toBeVisible();
    expect(screen.getByText("Group: News")).toBeVisible();
    const favoriteButton = screen.getByRole("button", {
      name: "Add Test video to favorites",
    });
    expect(favoriteButton.closest("section")).not.toBeNull();
    fireEvent.click(favoriteButton);

    expect(toggleFavorite).toHaveBeenCalledOnce();
  });

  it("uses the supplied video thumbnail as the poster and starts when ready", () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue();
    render(
      <MediaPlayer
        source={{
          ...source,
          thumbnailUrl: "https://cdn.example/video-poster.jpg",
        }}
      />,
    );
    const video = screen.getByLabelText("Test video") as HTMLVideoElement;

    expect(video.poster).toBe("https://cdn.example/video-poster.jpg");
    fireEvent(video, new Event("canplay"));

    expect(play).toHaveBeenCalledOnce();
  });

  it("uses a black poster instead of a default video icon when no thumbnail exists", () => {
    render(<MediaPlayer source={source} />);
    const video = screen.getByLabelText("Test video") as HTMLVideoElement;

    expect(video).toHaveAttribute("data-video-background", "black");
    expect(video.getAttribute("poster")).toContain('fill="%23000"');
  });

  it("falls back from audio-only Android HLS to native video playback", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue(
      "maybe",
    );
    render(<MediaPlayer source={hlsVideoSource} />);
    const video = screen.getByLabelText("Test video") as HTMLVideoElement;

    await waitFor(() => {
      expect(hlsEngine.loadSource).toHaveBeenCalledWith(hlsVideoSource.url);
    });

    Object.defineProperty(video, "paused", {
      configurable: true,
      value: false,
    });
    vi.useFakeTimers();
    fireEvent.playing(video);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(hlsEngine.destroy).toHaveBeenCalled();
    expect(video).toHaveAttribute("src", hlsVideoSource.url);

    fireEvent.playing(video);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(video.pause).toHaveBeenCalled();
    expect(screen.getByRole("alert")).toHaveTextContent(
      "This stream is playing audio but has no video track available to this device.",
    );
  });

  it("keeps Android HLS playback when video frames are available", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    vi.spyOn(HTMLMediaElement.prototype, "canPlayType").mockReturnValue(
      "maybe",
    );
    render(<MediaPlayer source={hlsVideoSource} />);
    const video = screen.getByLabelText("Test video") as HTMLVideoElement;

    await waitFor(() => {
      expect(hlsEngine.loadSource).toHaveBeenCalledWith(hlsVideoSource.url);
    });

    Object.defineProperties(video, {
      paused: { configurable: true, value: false },
      videoWidth: { configurable: true, value: 1280 },
      videoHeight: { configurable: true, value: 720 },
    });
    vi.useFakeTimers();
    fireEvent.playing(video);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000);
    });

    expect(hlsEngine.destroy).not.toHaveBeenCalled();
    expect(video).not.toHaveAttribute("src", hlsVideoSource.url);
    expect(
      screen.queryByText(
        "This stream is playing audio but has no video track available to this device.",
      ),
    ).toBeNull();
  });

  it("hides idle controls after 3.5 seconds and reveals them on touch", () => {
    vi.useFakeTimers();
    render(<MediaPlayer source={source} />);
    const video = screen.getByLabelText("Test video") as HTMLVideoElement;
    const controls = screen
      .getByRole("slider", { name: "Seek video" })
      .closest("section");
    if (!controls) throw new Error("Expected the video control overlay.");
    stageFor(video);

    expect(controls).toHaveClass("opacity-100");
    act(() => vi.advanceTimersByTime(3500));
    expect(controls).toHaveClass("pointer-events-none", "opacity-0");

    fireEvent.click(video, { clientX: 150, clientY: 100 });
    expect(controls).toHaveClass("opacity-100");
  });

  it("opens a built-in video list and selects a queued video", () => {
    const onSelectVideoTrack = vi.fn();
    const queue = [
      {
        id: "library-item-1",
        kind: "video" as const,
        filename: "first.mp4",
        title: "Test video",
        creator: "Test creator",
        thumbnailUrl: "",
      },
      {
        id: "library-item-2",
        kind: "video" as const,
        filename: "next.mp4",
        title: "Next video",
        creator: "Test creator",
        thumbnailUrl: "",
      },
    ];
    render(
      <MediaPlayer
        source={source}
        videoQueue={queue}
        onSelectVideoTrack={onSelectVideoTrack}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Open video list" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Next video" }));

    expect(onSelectVideoTrack).toHaveBeenCalledWith("library-item-2");
    expect(screen.queryByRole("menu", { name: "Video list" })).toBeNull();
  });

  it("releases the orientation lock when fullscreen ends outside the player", async () => {
    const originalFullscreen = Object.getOwnPropertyDescriptor(
      document,
      "fullscreenElement",
    );
    const originalExitFullscreen = Object.getOwnPropertyDescriptor(
      document,
      "exitFullscreen",
    );
    const originalOrientation = Object.getOwnPropertyDescriptor(
      window.screen,
      "orientation",
    );
    let fullscreenElement: Element | null = null;
    const orientation = {
      lock: vi.fn().mockResolvedValue(undefined),
      unlock: vi.fn(),
    };
    Object.defineProperty(document, "fullscreenElement", {
      configurable: true,
      get: () => fullscreenElement,
    });
    Object.defineProperty(document, "exitFullscreen", {
      configurable: true,
      value: vi.fn(async () => {
        fullscreenElement = null;
        fireEvent(document, new Event("fullscreenchange"));
      }),
    });
    Object.defineProperty(window.screen, "orientation", {
      configurable: true,
      value: orientation,
    });

    try {
      const { unmount } = render(<MediaPlayer source={source} />);
      const stage = stageFor(
        screen.getByLabelText("Test video") as HTMLVideoElement,
      );
      const playerRoot = stage.parentElement;
      if (!playerRoot) throw new Error("Expected the player root.");
      Object.defineProperty(playerRoot, "requestFullscreen", {
        configurable: true,
        value: vi.fn(async () => {
          fullscreenElement = playerRoot;
          fireEvent(document, new Event("fullscreenchange"));
        }),
      });

      fireEvent.click(
        screen.getByRole("button", {
          name: "Rotate screen and lock landscape",
        }),
      );
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Unlock screen orientation" }),
        ).toBeVisible(),
      );
      expect(orientation.lock).toHaveBeenCalledWith("landscape");

      fullscreenElement = null;
      fireEvent(document, new Event("fullscreenchange"));

      expect(orientation.unlock).toHaveBeenCalledOnce();
      expect(
        screen.getByRole("button", {
          name: "Rotate screen and lock landscape",
        }),
      ).toBeVisible();
      unmount();
    } finally {
      if (originalFullscreen) {
        Object.defineProperty(
          document,
          "fullscreenElement",
          originalFullscreen,
        );
      } else {
        Reflect.deleteProperty(document, "fullscreenElement");
      }
      if (originalExitFullscreen) {
        Object.defineProperty(
          document,
          "exitFullscreen",
          originalExitFullscreen,
        );
      } else {
        Reflect.deleteProperty(document, "exitFullscreen");
      }
      if (originalOrientation) {
        Object.defineProperty(
          window.screen,
          "orientation",
          originalOrientation,
        );
      } else {
        Reflect.deleteProperty(window.screen, "orientation");
      }
    }
  });

  it("can lock the video controls and expose an unlock action", () => {
    render(<MediaPlayer source={source} />);

    fireEvent.click(
      screen.getByRole("button", { name: "Lock video controls" }),
    );

    expect(
      screen.getByRole("button", { name: "Unlock video controls" }),
    ).toBeVisible();
    expect(screen.queryByRole("button", { name: "Play video" })).toBeNull();
  });

  it("toggles playback when the center of the video is double-tapped", () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue();
    render(<MediaPlayer source={source} />);
    const video = screen.getByLabelText("Test video") as HTMLVideoElement;
    stageFor(video);

    fireEvent.click(video, { clientX: 150, clientY: 100 });
    fireEvent.click(video, { clientX: 150, clientY: 100 });

    expect(play).toHaveBeenCalledTimes(1);
  });

  it("supports swipe-to-seek and edge volume/brightness gestures", () => {
    render(<MediaPlayer source={source} />);
    const video = screen.getByLabelText("Test video") as HTMLVideoElement;
    const stage = stageFor(video);
    Object.defineProperty(video, "duration", {
      configurable: true,
      value: 60,
    });
    video.currentTime = 15;
    fireEvent.loadedMetadata(video);

    fireEvent.pointerDown(stage, {
      pointerId: 1,
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerMove(stage, {
      pointerId: 1,
      clientX: 200,
      clientY: 100,
    });
    fireEvent.pointerUp(stage, { pointerId: 1 });
    expect(video.currentTime).toBe(35);

    fireEvent.pointerDown(stage, {
      pointerId: 2,
      clientX: 290,
      clientY: 100,
    });
    fireEvent.pointerMove(stage, {
      pointerId: 2,
      clientX: 290,
      clientY: 150,
    });
    expect(video.volume).toBeCloseTo(0.75);
    fireEvent.pointerUp(stage, { pointerId: 2 });

    fireEvent.pointerDown(stage, {
      pointerId: 3,
      clientX: 10,
      clientY: 100,
    });
    fireEvent.pointerMove(stage, {
      pointerId: 3,
      clientX: 10,
      clientY: 50,
    });
    expect(video.style.filter).toBe("brightness(1.25)");
    fireEvent.pointerUp(stage, { pointerId: 3 });
  });

  it("uses Android system media volume for video controls", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    nativePlayback.getVolume.mockResolvedValue({ volume: 0.4 });
    nativePlayback.setVolume.mockResolvedValue({ volume: 0.6 });
    render(<MediaPlayer source={source} />);
    const video = screen.getByLabelText("Test video") as HTMLVideoElement;
    const volumeSlider = screen.getByRole("slider", { name: "Video volume" });

    await waitFor(() => expect(volumeSlider).toHaveValue("0.4"));
    fireEvent.change(volumeSlider, { target: { value: "0.6" } });

    await waitFor(() =>
      expect(nativePlayback.setVolume).toHaveBeenCalledWith(0.6),
    );

    const stage = stageFor(video);
    fireEvent.pointerDown(stage, {
      pointerId: 7,
      clientX: 290,
      clientY: 100,
    });
    fireEvent.pointerMove(stage, {
      pointerId: 7,
      clientX: 290,
      clientY: 60,
    });
    await waitFor(() =>
      expect(nativePlayback.setVolume).toHaveBeenCalledWith(0.8),
    );
    expect(video.volume).toBe(1);
  });

  it("honors disabled gesture preferences without disabling tap-to-play", () => {
    window.localStorage.setItem(
      PLAYBACK_PREFERENCES_KEY,
      JSON.stringify({
        ...DEFAULT_PLAYBACK_PREFERENCES,
        volumeGestures: false,
        brightnessGestures: false,
        swipeToSeek: false,
        twoFingerZoom: false,
        doubleTapToSeek: false,
      }),
    );
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue();
    render(<MediaPlayer source={source} />);
    const video = screen.getByLabelText("Test video") as HTMLVideoElement;
    const stage = stageFor(video);
    const initialFilter = video.style.filter;
    Object.defineProperty(video, "duration", {
      configurable: true,
      value: 60,
    });
    video.currentTime = 15;

    fireEvent.pointerDown(stage, {
      pointerId: 1,
      clientX: 290,
      clientY: 100,
    });
    fireEvent.pointerMove(stage, {
      pointerId: 1,
      clientX: 290,
      clientY: 150,
    });
    fireEvent.pointerUp(stage, { pointerId: 1 });
    fireEvent.pointerDown(stage, {
      pointerId: 2,
      clientX: 10,
      clientY: 100,
    });
    fireEvent.pointerMove(stage, {
      pointerId: 2,
      clientX: 10,
      clientY: 50,
    });
    fireEvent.pointerUp(stage, { pointerId: 2 });
    fireEvent.pointerDown(stage, {
      pointerId: 3,
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerDown(stage, {
      pointerId: 4,
      clientX: 200,
      clientY: 100,
    });
    fireEvent.pointerMove(stage, {
      pointerId: 4,
      clientX: 250,
      clientY: 100,
    });
    fireEvent.pointerUp(stage, { pointerId: 3 });
    fireEvent.pointerUp(stage, { pointerId: 4 });

    fireEvent.click(video, { clientX: 290, clientY: 100 });
    fireEvent.click(video, { clientX: 290, clientY: 100 });
    fireEvent.click(video, { clientX: 150, clientY: 100 });
    fireEvent.click(video, { clientX: 150, clientY: 100 });

    expect(video.volume).toBe(1);
    expect(video.style.filter).toBe(initialFilter);
    expect(video.currentTime).toBe(15);
    expect(video.style.transform).toBe("scale(1)");
    expect(play).toHaveBeenCalledOnce();
  });

  it("zooms video with two-finger gestures", () => {
    render(<MediaPlayer source={source} />);
    const video = screen.getByLabelText("Test video") as HTMLVideoElement;
    const stage = stageFor(video);

    fireEvent.pointerDown(stage, {
      pointerId: 1,
      clientX: 100,
      clientY: 100,
    });
    fireEvent.pointerDown(stage, {
      pointerId: 2,
      clientX: 200,
      clientY: 100,
    });
    fireEvent.pointerMove(stage, {
      pointerId: 2,
      clientX: 250,
      clientY: 100,
    });

    expect(video.style.transform).toBe("scale(1.5)");
  });

  it("shows a title transition when a queued video changes", () => {
    const { rerender } = render(<MediaPlayer source={source} />);

    rerender(
      <MediaPlayer
        source={{
          ...source,
          playbackId: "library-item-2",
          title: "Next video",
        }}
      />,
    );

    expect(screen.getByText("Now playing: Next video")).toBeVisible();
  });

  it("registers lock-screen playback actions through Media Session", () => {
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      "mediaSession",
    );
    const handlers = new Map<
      MediaSessionAction,
      MediaSessionActionHandler | null
    >();
    const session: MediaSession = {
      metadata: null,
      playbackState: "none",
      setActionHandler: (action, handler) => {
        handlers.set(action, handler);
      },
      setPositionState: () => {},
      setCameraActive: async () => {},
      setMicrophoneActive: async () => {},
    };
    class MockMediaMetadata {
      constructor(readonly init: MediaMetadataInit) {}
    }
    Object.defineProperty(navigator, "mediaSession", {
      configurable: true,
      value: session,
    });
    vi.stubGlobal("MediaMetadata", MockMediaMetadata);
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue();

    try {
      const { unmount } = render(<MediaPlayer source={audioSource} />);
      const audio = screen.getByLabelText("Test audio");
      expect(session.metadata).toBeInstanceOf(MockMediaMetadata);
      expect(handlers.get("play")).toBeTypeOf("function");
      expect(handlers.get("pause")).toBeTypeOf("function");

      const playAction = handlers.get("play");
      if (!playAction) throw new Error("Expected a lock-screen play action.");
      playAction({ action: "play" });
      expect(play).toHaveBeenCalledOnce();

      fireEvent.play(audio);
      expect(session.playbackState).toBe("playing");
      unmount();
      expect(session.playbackState).toBe("none");
      expect(handlers.get("play")).toBeNull();
    } finally {
      if (originalDescriptor) {
        Object.defineProperty(navigator, "mediaSession", originalDescriptor);
      } else {
        Reflect.deleteProperty(navigator, "mediaSession");
      }
      vi.unstubAllGlobals();
    }
  });

  it("provides audio transport, queue, favorites, repeat, and shuffle controls", () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue();
    const onSelectAudioTrack = vi.fn();
    const onNavigateAudioTrack = vi.fn();
    const onAudioEnded = vi.fn();
    const queue = [
      {
        id: "audio-track-1",
        title: "Test audio",
        creator: "Test artist",
        kind: "audio" as const,
        filename: "test.mp3",
        thumbnailUrl: "",
        extension: "mp3" as const,
        qualityLabel: "320 kbps",
        durationSec: 60,
        sizeBytes: 100,
        downloadedAt: "2026-01-01T00:00:00.000Z",
        filePath: "",
        sourceUrl: "https://example.com/audio",
        platform: "other" as const,
      },
      {
        id: "audio-track-2",
        title: "Next audio",
        creator: "Test artist",
        kind: "audio" as const,
        filename: "next.mp3",
        thumbnailUrl: "",
        extension: "mp3" as const,
        qualityLabel: "320 kbps",
        durationSec: 60,
        sizeBytes: 100,
        downloadedAt: "2026-01-01T00:00:00.000Z",
        filePath: "",
        sourceUrl: "https://example.com/next",
        platform: "other" as const,
      },
    ];
    render(
      <MediaPlayer
        source={audioSource}
        audioQueue={queue}
        onSelectAudioTrack={onSelectAudioTrack}
        onNavigateAudioTrack={onNavigateAudioTrack}
        onAudioEnded={onAudioEnded}
      />,
    );
    const audio = screen.getByLabelText("Test audio") as HTMLAudioElement;
    Object.defineProperty(audio, "duration", {
      configurable: true,
      value: 60,
    });
    fireEvent.loadedMetadata(audio);

    fireEvent.click(screen.getByRole("button", { name: "Play audio" }));
    fireEvent.change(screen.getByRole("slider", { name: "Seek audio" }), {
      target: { value: "30" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Show audio queue" }));
    fireEvent.click(
      screen.getByRole("button", { name: /Next audio Test artist/ }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Turn shuffle on" }));
    fireEvent.click(screen.getByRole("button", { name: "Repeat mode: off" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Add Test audio to favorites" }),
    );
    fireEvent.ended(audio);

    expect(play).toHaveBeenCalledTimes(1);
    expect(audio.currentTime).toBe(30);
    expect(onSelectAudioTrack).toHaveBeenCalledWith("audio-track-2");
    expect(onNavigateAudioTrack).not.toHaveBeenCalled();
    expect(onAudioEnded).toHaveBeenCalledOnce();
    expect(loadPlaybackPosition("media:audio-track-1")).toBeNull();
    expect(window.localStorage.getItem("mediadock.audio-favorites.v1")).toBe(
      JSON.stringify(["audio-track-1"]),
    );
    expect(
      screen.getByRole("button", { name: "Repeat mode: one" }),
    ).toBeVisible();
  });

  it("starts a newly loaded audio track automatically", () => {
    const play = vi
      .spyOn(HTMLMediaElement.prototype, "play")
      .mockResolvedValue();
    render(<MediaPlayer source={audioSource} />);

    fireEvent.canPlay(screen.getByLabelText("Test audio"));

    expect(play).toHaveBeenCalledOnce();
  });

  it("uses horizontal artwork swipes to navigate audio tracks", () => {
    const onNavigateAudioTrack = vi.fn();
    render(
      <MediaPlayer
        source={{
          ...audioSource,
          thumbnailUrl: "https://example.com/artwork.jpg",
        }}
        audioExpanded
        onNavigateAudioTrack={onNavigateAudioTrack}
      />,
    );
    const artwork = screen.getByRole("img", { name: "Test audio artwork" });

    fireEvent.pointerDown(artwork, {
      pointerId: 7,
      button: 0,
      clientX: 220,
      clientY: 100,
    });
    fireEvent.pointerUp(artwork, {
      pointerId: 7,
      clientX: 100,
      clientY: 110,
    });

    expect(onNavigateAudioTrack).toHaveBeenCalledWith(1);
  });

  it("shows matching lyrics automatically while the expanded player is open", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            plainLyrics: "First lyric line\nSecond lyric line",
            syncedLyrics:
              "[00:00.00]First lyric line\n[00:02.00]Second lyric line",
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    render(
      <MediaPlayer
        source={{ ...audioSource, creator: "Test artist" }}
        audioExpanded
      />,
    );

    expect(
      await screen.findByRole("region", { name: "Song lyrics" }),
    ).toHaveTextContent("First lyric line");
    expect(globalThis.fetch).toHaveBeenCalledWith(
      expect.stringContaining("track_name=Test+audio&artist_name=Test+artist"),
      expect.any(Object),
    );
  });

  it("moves lyrics between timed lines without waiting for media timeupdate events", () => {
    let updateFrame: FrameRequestCallback | undefined;
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      updateFrame = callback;
      return 1;
    });
    vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => {});
    render(
      <MediaPlayer
        source={{
          ...audioSource,
          lyrics: "First lyric line\nSecond lyric line",
        }}
        audioExpanded
      />,
    );
    const audio = screen.getByLabelText("Test audio") as HTMLAudioElement;
    Object.defineProperty(audio, "duration", {
      configurable: true,
      value: 4,
    });
    Object.defineProperty(audio, "paused", {
      configurable: true,
      get: () => false,
    });
    fireEvent.loadedMetadata(audio);
    fireEvent.play(audio);
    audio.currentTime = 2;

    act(() => updateFrame?.(16));

    expect(
      screen.getByRole("region", { name: "Song lyrics" }).firstElementChild,
    ).toHaveStyle({ transform: "translate3d(0, -1.4rem, 0)" });
  });

  it("offers a web search when the lyrics service finds no lyrics", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    render(
      <MediaPlayer
        source={{ ...audioSource, creator: "Test artist" }}
        audioExpanded
      />,
    );

    expect(
      await screen.findByText("No lyrics were found for this song."),
    ).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Search the web for lyrics" }),
    ).toHaveAttribute("target", "_blank");
  });

  it("shows supplied album artwork in the audio player", () => {
    render(
      <MediaPlayer
        source={{
          ...audioSource,
          thumbnailUrl: "data:image/jpeg;base64,cover",
        }}
      />,
    );

    expect(
      screen.getByRole("img", { name: "Test audio artwork" }),
    ).toHaveAttribute("src", "data:image/jpeg;base64,cover");
  });

  it("publishes Android audio playback and handles notification actions", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    const onNavigateAudioTrack = vi.fn();
    const { unmount } = render(
      <MediaPlayer
        source={{ ...audioSource, creator: "Test artist" }}
        audioQueue={[
          {
            id: "audio-track-1",
            title: "Test audio",
            creator: "Test artist",
            kind: "audio",
            filename: "test.mp3",
            thumbnailUrl: "",
            extension: "mp3",
            qualityLabel: "320 kbps",
            durationSec: 60,
            sizeBytes: 100,
            downloadedAt: "2026-01-01T00:00:00.000Z",
            filePath: "",
            sourceUrl: "https://example.com/audio",
            platform: "other",
          },
          {
            id: "audio-track-2",
            title: "Next audio",
            creator: "Test artist",
            kind: "audio",
            filename: "next.mp3",
            thumbnailUrl: "",
            extension: "mp3",
            qualityLabel: "320 kbps",
            durationSec: 60,
            sizeBytes: 100,
            downloadedAt: "2026-01-01T00:00:00.000Z",
            filePath: "",
            sourceUrl: "https://example.com/next",
            platform: "other",
          },
        ]}
        onNavigateAudioTrack={onNavigateAudioTrack}
      />,
    );
    const audio = screen.getByLabelText("Test audio") as HTMLAudioElement;
    Object.defineProperty(audio, "duration", {
      configurable: true,
      value: 60,
    });

    fireEvent.play(audio);
    await waitFor(() =>
      expect(nativePlayback.update).toHaveBeenCalledWith(
        expect.objectContaining({
          title: "Test audio",
          artist: "Test artist",
          isPlaying: true,
          canSkipPrevious: false,
          canSkipNext: true,
        }),
      ),
    );
    await waitFor(() => expect(nativePlayback.listener).toBeTypeOf("function"));

    nativePlayback.listener?.({ action: "seekTo", positionSeconds: 24 });
    expect(audio.currentTime).toBe(24);
    nativePlayback.listener?.({ action: "next", positionSeconds: 24 });
    expect(onNavigateAudioTrack).toHaveBeenCalledWith(1);

    fireEvent.pause(audio);
    expect(nativePlayback.update).toHaveBeenLastCalledWith(
      expect.objectContaining({ isPlaying: false }),
    );
    unmount();
    await waitFor(() => expect(nativePlayback.stop).toHaveBeenCalledOnce());
  });

  it("does not start Android background playback for video", () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    render(<MediaPlayer source={source} />);

    fireEvent.play(screen.getByLabelText("Test video"));

    expect(nativePlayback.update).not.toHaveBeenCalled();
  });
});
