import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type MouseEvent as ReactMouseEvent,
  type ChangeEvent,
} from "react";
import { Capacitor } from "@capacitor/core";
import { registerAndroidBackHandler } from "@/lib/back-navigation.ts";
import {
  Check,
  Captions,
  ChevronDown,
  Heart,
  Info,
  ListMusic,
  ListVideo,
  Lock,
  LoaderCircle,
  Maximize,
  Minimize,
  Pause,
  Play,
  Repeat,
  Repeat1,
  RotateCcw,
  RotateCw,
  Shuffle,
  SkipBack,
  SkipForward,
  Unlock,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  getMediaPlaybackErrorMessage,
  type RemoteMediaSource,
} from "@/lib/media-player.ts";
import type { MediaQueueItem } from "@/services/types.ts";
import {
  addNativePlaybackListener,
  getNativeMediaVolume,
  setNativeMediaVolume,
  stopNativePlayback,
  updateNativePlayback,
} from "@/services/native-background-playback.ts";
import {
  setNativeImmersiveMode,
  setNativeOrientationLock,
} from "@/services/native-display.ts";
import { Button } from "@/components/ui/button.tsx";
import MediaThumb from "@/components/media-thumb.tsx";
import MediaPlayerActions from "@/components/media-player-actions.tsx";
import { useAudioFavorites } from "@/hooks/use-audio-favorites.ts";
import { usePlaybackPreferences } from "@/hooks/use-playback-preferences.ts";
import {
  clearPlaybackPosition,
  getPlaybackPositionKey,
  loadPlaybackPosition,
  loadPlaybackPreferences,
  savePlaybackPosition,
} from "@/services/playback-preferences.ts";
import { searchTrackLyrics, type TrackLyrics } from "@/services/lyrics.ts";

type MediaPlayerProps = {
  source: RemoteMediaSource & { title: string };
  synchronizedPlayback?: {
    position: number;
    playing: boolean;
    playbackRate: number;
    serverTimestamp: number;
  };
  onPlaybackStateChange?: (state: {
    position: number;
    playing: boolean;
    playbackRate: number;
    serverTimestamp: number;
  }) => void;
  isChannelFavorite?: boolean;
  onToggleChannelFavorite?: () => void;
  channelNumber?: string;
  audioQueue?: MediaQueueItem[];
  videoQueue?: MediaQueueItem[];
  onSelectAudioTrack?: (itemId: string) => void;
  onSelectVideoTrack?: (itemId: string) => void;
  onNavigateAudioTrack?: (direction: -1 | 1) => void;
  onNavigateVideoTrack?: (direction: -1 | 1) => void;
  onAudioEnded?: () => void;
  onPlayAsAudio?: () => void;
  onClosePlayer?: () => void;
  onMinimizeAudio?: () => void;
  onExpandAudio?: () => void;
  audioExpanded?: boolean;
  audioDock?: boolean;
};

type PlayerAspect = "fit" | "fill" | "original";
type GestureMode = "seek" | "volume" | "brightness";
type PlayerGesture = {
  pointerId: number;
  mode: GestureMode;
  startX: number;
  startY: number;
  startValue: number;
};
type DisplayLyricLine = { time: number; text: string };
const BLACK_VIDEO_POSTER =
  'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"%3E%3Crect width="1" height="1" fill="%23000"/%3E%3C/svg%3E';
type LyricsViewState = {
  sourceKey: string;
  lyrics: TrackLyrics | null;
  open: boolean;
  loading: boolean;
  error: string | null;
};

function getDisplayLyricLines(
  lyrics: TrackLyrics | null,
  fallbackLyrics: string | undefined,
  duration: number,
): DisplayLyricLine[] {
  const syncedText = lyrics?.syncedLyrics;
  if (syncedText) {
    const syncedLines = syncedText.split(/\r?\n/).flatMap((line) => {
      const match = line.match(/^\[(\d+):(\d{2})(?:\.(\d{1,3}))?\](.*)$/);
      if (!match) return [];
      const fraction = match[3] ? Number(`0.${match[3]}`) : 0;
      return [
        {
          time: Number(match[1]) * 60 + Number(match[2]) + fraction,
          text: match[4].trim(),
        },
      ];
    });
    if (syncedLines.length > 0) return syncedLines;
  }

  const text = lyrics?.plainLyrics ?? fallbackLyrics;
  if (!text) return [];
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.map((line, index) => ({
    time:
      lines.length > 1 && duration > 0
        ? (index / (lines.length - 1)) * duration
        : 0,
    text: line,
  }));
}

function getLyricScrollPosition(
  lines: DisplayLyricLine[],
  playbackTime: number,
): number {
  if (lines.length === 0) return 0;
  let index = 0;
  while (
    index < lines.length - 1 &&
    (lines[index + 1]?.time ?? Infinity) <= playbackTime
  ) {
    index += 1;
  }
  const current = lines[index];
  const next = lines[index + 1];
  if (!current || !next || next.time <= current.time) return index;
  const progress = Math.max(
    0,
    Math.min(1, (playbackTime - current.time) / (next.time - current.time)),
  );
  return index + progress;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const minutes = Math.floor(seconds / 60);
  const remaining = Math.floor(seconds % 60);
  return `${minutes}:${remaining.toString().padStart(2, "0")}`;
}

export default function MediaPlayer({
  source,
  synchronizedPlayback,
  onPlaybackStateChange,
  isChannelFavorite,
  onToggleChannelFavorite,
  channelNumber,
  audioQueue = [],
  videoQueue = [],
  onSelectAudioTrack,
  onSelectVideoTrack,
  onNavigateAudioTrack,
  onNavigateVideoTrack,
  onAudioEnded,
  onPlayAsAudio,
  onClosePlayer,
  onMinimizeAudio,
  onExpandAudio,
  audioExpanded = false,
  audioDock = false,
}: MediaPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const playerRootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const lyricsTrackRef = useRef<HTMLDivElement>(null);
  const pendingSystemVolume = useRef<number | null>(null);
  const systemVolumeWriteActive = useRef(false);
  const resumedPositionKey = useRef<string | null>(null);
  const lastSavedPosition = useRef(0);
  const autoplaySourceKey = useRef<string | null>(null);
  const activePointers = useRef(new Map<number, { x: number; y: number }>());
  const audioSwipe = useRef<{
    pointerId: number;
    x: number;
    y: number;
  } | null>(null);
  const gesture = useRef<PlayerGesture | null>(null);
  const pinch = useRef<{ distance: number; scale: number } | null>(null);
  const lastTap = useRef<{ time: number; side: -1 | 0 | 1 } | null>(null);
  const ignoreClickUntil = useRef(0);
  const feedbackTimer = useRef<number | null>(null);
  const orientationLockedRef = useRef(false);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioGainRef = useRef<GainNode | null>(null);
  const audioSourceConnected = useRef(false);
  const lastNativePlaybackSync = useRef(0);
  const lastProjectorPlaybackSync = useRef(0);
  const suppressNativePlaybackSync = useRef(false);
  const onNavigateAudioTrackRef = useRef(onNavigateAudioTrack);
  const lyricsRequest = useRef<AbortController | null>(null);
  const previousTitle = useRef(source.title);
  const lyricsSourceKey = `${source.playbackId ?? source.url}\u0000${source.title}`;
  const initialTrackLyrics = useMemo(
    () =>
      source.lyrics ? { plainLyrics: source.lyrics, syncedLyrics: null } : null,
    [source.lyrics],
  );
  const [error, setError] = useState<string | null>(null);
  const [aspect, setAspect] = useState<PlayerAspect>("fit");
  const [controlsVisible, setControlsVisible] = useState(true);
  const [controlsLocked, setControlsLocked] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [orientationLocked, setOrientationLocked] = useState(false);
  const [controlsActivity, setControlsActivity] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [brightness, setBrightness] = useState(1);
  const [zoom, setZoom] = useState(1);
  const [gestureFeedback, setGestureFeedback] = useState("");
  const [boostEnabled, setBoostEnabled] = useState(false);
  const [transitionTitle, setTransitionTitle] = useState("");
  const [aspectMenuOpen, setAspectMenuOpen] = useState(false);
  const [videoListOpen, setVideoListOpen] = useState(false);
  const [audioQueueOpen, setAudioQueueOpen] = useState(false);
  const [lyricsState, setLyricsState] = useState<LyricsViewState>(() => ({
    sourceKey: lyricsSourceKey,
    lyrics: initialTrackLyrics,
    open: Boolean(source.lyrics),
    loading: false,
    error: null,
  }));
  const [framePoster, setFramePoster] = useState<string | null>(null);
  const [streamStatus, setStreamStatus] = useState<
    "connecting" | "available" | "unavailable"
  >("connecting");
  const [isBuffering, setIsBuffering] = useState(true);
  const [videoHeight, setVideoHeight] = useState(0);
  const [qualityOptions, setQualityOptions] = useState<
    { index: number; height: number }[]
  >([]);
  const [currentQuality, setCurrentQuality] = useState(-1);
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false);
  const [infoOpen, setInfoOpen] = useState(false);
  const [retryKey, setRetryKey] = useState(0);
  const hlsInstanceRef = useRef<import("hls.js").default | null>(null);
  const { preferences, update: updatePreferences } = usePlaybackPreferences();
  const {
    favorites,
    error: favoriteError,
    toggle: toggleFavorite,
  } = useAudioFavorites();
  const isAndroid = Capacitor.getPlatform() === "android";
  const isFavorite = Boolean(
    source.playbackId && favorites.includes(source.playbackId),
  );
  const positionKey = getPlaybackPositionKey(source);
  const audioQueueIndex = audioQueue.findIndex(
    (item) => item.id === source.playbackId,
  );
  const supportsMediaSession =
    isAndroid ||
    (typeof navigator !== "undefined" &&
      Boolean(navigator.mediaSession) &&
      typeof MediaMetadata !== "undefined");
  const videoQueueIndex = videoQueue.findIndex(
    (item) => item.id === source.playbackId,
  );
  const nextVideoItem =
    videoQueue[videoQueueIndex + 1] ??
    (preferences.repeatMode === "all" ? videoQueue[0] : undefined);
  const currentLyricsState =
    lyricsState.sourceKey === lyricsSourceKey
      ? lyricsState
      : {
          sourceKey: lyricsSourceKey,
          lyrics: initialTrackLyrics,
          open: Boolean(source.lyrics),
          loading: false,
          error: null,
        };
  const {
    lyrics: trackLyrics,
    open: lyricsOpen,
    loading: lyricsLoading,
    error: lyricsError,
  } = currentLyricsState;
  const updateLyricsState = useCallback(
    (patch: Partial<LyricsViewState>) => {
      setLyricsState((current) => ({
        ...(current.sourceKey === lyricsSourceKey
          ? current
          : {
              sourceKey: lyricsSourceKey,
              lyrics: initialTrackLyrics,
              open: Boolean(source.lyrics),
              loading: false,
              error: null,
            }),
        ...patch,
      }));
    },
    [initialTrackLyrics, lyricsSourceKey, source.lyrics],
  );
  const lyricLines = useMemo(
    () => getDisplayLyricLines(trackLyrics, source.lyrics, duration),
    [duration, source.lyrics, trackLyrics],
  );
  let currentLyricIndex = 0;
  for (let index = 0; index < lyricLines.length; index += 1) {
    if ((lyricLines[index]?.time ?? Infinity) > currentTime) break;
    currentLyricIndex = index;
  }
  const lyricWindowStartIndex = Math.floor(currentLyricIndex / 8) * 8;
  const visibleLyricLines = lyricLines.slice(
    lyricWindowStartIndex,
    lyricWindowStartIndex + 24,
  );

  useEffect(() => {
    lyricsRequest.current?.abort();
    lyricsRequest.current = null;
    if (source.element !== "audio" || !audioExpanded || source.lyrics) {
      return undefined;
    }

    const controller = new AbortController();
    lyricsRequest.current = controller;
    void Promise.resolve()
      .then(() => {
        if (controller.signal.aborted) return null;
        updateLyricsState({ open: true, loading: true, error: null });
        return searchTrackLyrics(
          source.mediaInfo?.title ?? source.title,
          source.creator ?? source.mediaInfo?.creator ?? "",
          controller.signal,
        );
      })
      .then((result) => {
        if (controller.signal.aborted || !result) {
          if (!controller.signal.aborted) {
            updateLyricsState({
              open: true,
              lyrics: null,
              error: "No lyrics were found for this song.",
            });
          }
          return;
        }
        updateLyricsState({ open: true, lyrics: result, error: null });
      })
      .catch((caughtError: unknown) => {
        if (controller.signal.aborted) return;
        updateLyricsState({
          open: true,
          error:
            caughtError instanceof Error
              ? caughtError.message
              : "Lyrics could not be searched right now.",
        });
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          updateLyricsState({ loading: false });
          lyricsRequest.current = null;
        }
      });
    return () => lyricsRequest.current?.abort();
  }, [
    audioExpanded,
    lyricsSourceKey,
    source.creator,
    source.element,
    source.lyrics,
    source.mediaInfo?.creator,
    source.mediaInfo?.title,
    source.title,
    updateLyricsState,
  ]);

  useEffect(() => {
    onNavigateAudioTrackRef.current = onNavigateAudioTrack;
  }, [onNavigateAudioTrack]);

  useEffect(() => {
    if (!audioExpanded) return;
    return registerAndroidBackHandler(() => {
      if (audioQueueOpen) {
        setAudioQueueOpen(false);
        return true;
      }
      onMinimizeAudio?.();
      return true;
    });
  }, [audioExpanded, audioQueueOpen, onMinimizeAudio]);

  const syncNativePlayback = useCallback(
    (force = false, playingOverride?: boolean) => {
      if (
        !isAndroid ||
        source.element !== "audio" ||
        suppressNativePlaybackSync.current
      ) {
        return;
      }
      const player = audioRef.current;
      if (!player) return;
      const now = Date.now();
      if (!force && now - lastNativePlaybackSync.current < 1000) return;
      lastNativePlaybackSync.current = now;
      void updateNativePlayback({
        title: source.mediaInfo?.title ?? source.title,
        artist: source.creator ?? source.mediaInfo?.creator ?? "",
        artworkUrl: source.thumbnailUrl ?? "",
        positionSeconds: Number.isFinite(player.currentTime)
          ? player.currentTime
          : 0,
        durationSeconds: Number.isFinite(player.duration) ? player.duration : 0,
        isPlaying: playingOverride ?? !player.paused,
        canSkipPrevious:
          Boolean(onNavigateAudioTrack) &&
          audioQueueIndex >= 0 &&
          (audioQueueIndex > 0 || preferences.repeatMode === "all"),
        canSkipNext:
          Boolean(onNavigateAudioTrack) &&
          audioQueueIndex >= 0 &&
          (audioQueueIndex < audioQueue.length - 1 ||
            preferences.repeatMode === "all" ||
            preferences.shufflePlayback),
      }).catch((caughtError: unknown) => {
        setError(
          caughtError instanceof Error
            ? `Android background playback controls are unavailable: ${caughtError.message}`
            : "Android background playback controls are unavailable.",
        );
      });
    },
    [
      audioQueue.length,
      audioQueueIndex,
      isAndroid,
      onNavigateAudioTrack,
      preferences.repeatMode,
      preferences.shufflePlayback,
      source.creator,
      source.element,
      source.mediaInfo,
      source.thumbnailUrl,
      source.title,
    ],
  );

  const currentPlayer = useCallback(
    () => (source.element === "audio" ? audioRef.current : videoRef.current),
    [source.element],
  );

  const updateVideoVolume = useCallback(
    (nextVolume: number) => {
      setVolume(nextVolume);
      if (!isAndroid) {
        if (videoRef.current) videoRef.current.volume = nextVolume;
        return;
      }

      pendingSystemVolume.current = nextVolume;
      if (systemVolumeWriteActive.current) return;
      systemVolumeWriteActive.current = true;
      void (async () => {
        try {
          while (pendingSystemVolume.current !== null) {
            const requestedVolume = pendingSystemVolume.current;
            pendingSystemVolume.current = null;
            const result = await setNativeMediaVolume(requestedVolume);
            if (pendingSystemVolume.current === null) {
              setVolume(result.volume);
            }
          }
        } catch (caughtError) {
          pendingSystemVolume.current = null;
          setError(
            caughtError instanceof Error
              ? `Could not change Android media volume: ${caughtError.message}`
              : "Could not change Android media volume.",
          );
        } finally {
          systemVolumeWriteActive.current = false;
        }
      })();
    },
    [isAndroid],
  );

  useEffect(() => {
    if (!isAndroid || source.element !== "video") return undefined;
    let active = true;
    if (videoRef.current) videoRef.current.volume = 1;
    void getNativeMediaVolume()
      .then(({ volume: systemVolume }) => {
        if (active) setVolume(systemVolume);
      })
      .catch((caughtError: unknown) => {
        if (active) {
          setError(
            caughtError instanceof Error
              ? `Could not read Android media volume: ${caughtError.message}`
              : "Could not read Android media volume.",
          );
        }
      });
    return () => {
      active = false;
    };
  }, [isAndroid, source.element]);

  const updateLyricsTrack = useCallback(
    (playbackTime: number) => {
      const track = lyricsTrackRef.current;
      if (!track) return;
      const relativePosition =
        getLyricScrollPosition(lyricLines, playbackTime) -
        lyricWindowStartIndex;
      track.style.transform = `translate3d(0, -${relativePosition * 2.8}rem, 0)`;
    },
    [lyricLines, lyricWindowStartIndex],
  );

  useEffect(() => {
    if (
      !lyricsOpen ||
      lyricLines.length === 0 ||
      source.element !== "audio" ||
      !isPlaying
    ) {
      return undefined;
    }

    let frame = 0;
    const update = () => {
      const player = audioRef.current;
      updateLyricsTrack(
        player && Number.isFinite(player.currentTime) ? player.currentTime : 0,
      );
      if (player && !player.paused) {
        frame = window.requestAnimationFrame(update);
      }
    };
    update();
    return () => window.cancelAnimationFrame(frame);
  }, [
    isPlaying,
    lyricLines.length,
    lyricsOpen,
    source.element,
    updateLyricsTrack,
  ]);

  useEffect(() => {
    if (isPlaying || !lyricsOpen || source.element !== "audio") return;
    updateLyricsTrack(currentTime);
  }, [currentTime, isPlaying, lyricsOpen, source.element, updateLyricsTrack]);

  useEffect(() => {
    if (!isAndroid || source.element !== "audio") return undefined;
    let active = true;
    let listener: { remove: () => Promise<void> } | undefined;
    void addNativePlaybackListener((event) => {
      if (!active) return;
      const player = audioRef.current;
      if (!player) return;
      switch (event.action) {
        case "play":
          void player
            .play()
            .catch((caughtError: unknown) =>
              setError(
                caughtError instanceof Error
                  ? caughtError.message
                  : "Could not resume audio from the notification.",
              ),
            );
          break;
        case "pause":
          player.pause();
          break;
        case "stop":
          suppressNativePlaybackSync.current = true;
          player.pause();
          void stopNativePlayback()
            .catch((caughtError: unknown) => {
              console.error(
                "Could not stop Android background playback.",
                caughtError,
              );
            })
            .finally(() => {
              suppressNativePlaybackSync.current = false;
            });
          break;
        case "previous":
          onNavigateAudioTrackRef.current?.(-1);
          break;
        case "next":
          onNavigateAudioTrackRef.current?.(1);
          break;
        case "seekTo":
          if (Number.isFinite(player.duration)) {
            player.currentTime = Math.max(
              0,
              Math.min(player.duration, event.positionSeconds),
            );
            setCurrentTime(player.currentTime);
          }
          break;
      }
    })
      .then((handle) => {
        if (active) listener = handle;
        else void handle.remove();
      })
      .catch((caughtError: unknown) => {
        if (active) {
          setError(
            caughtError instanceof Error
              ? `Android media controls could not be connected: ${caughtError.message}`
              : "Android media controls could not be connected.",
          );
        }
      });
    return () => {
      active = false;
      if (listener) {
        void listener.remove().catch((caughtError: unknown) => {
          console.error(
            "Could not remove Android media control listener.",
            caughtError,
          );
        });
      }
      void stopNativePlayback().catch((caughtError: unknown) => {
        console.error(
          "Could not stop Android background playback.",
          caughtError,
        );
      });
    };
  }, [isAndroid, source.element]);

  const saveCurrentPosition = useCallback(
    (clear = false) => {
      const player = currentPlayer();
      if (!player || !positionKey) return;
      try {
        if (clear) {
          clearPlaybackPosition(positionKey);
        } else if (!Number.isFinite(player.duration)) {
          return;
        } else if (
          player.currentTime >= player.duration - 1 ||
          !loadPlaybackPreferences().resumePlayback
        ) {
          clearPlaybackPosition(positionKey);
        } else if (Number.isFinite(player.currentTime)) {
          savePlaybackPosition(positionKey, player.currentTime);
        }
      } catch (caughtError) {
        setError(
          caughtError instanceof Error
            ? caughtError.message
            : "Could not save the playback position.",
        );
      }
    },
    [currentPlayer, positionKey],
  );

  const handleLoadedMetadata = useCallback(() => {
    const player = currentPlayer();
    if (player && Number.isFinite(player.duration)) {
      setDuration(player.duration);
      setCurrentTime(player.currentTime);
      setVolume(player.volume);
    }
    if (!positionKey || resumedPositionKey.current === positionKey) return;
    resumedPositionKey.current = positionKey;
    try {
      if (!loadPlaybackPreferences().resumePlayback) return;
      const savedPosition = loadPlaybackPosition(positionKey);
      if (
        player &&
        savedPosition !== null &&
        Number.isFinite(player.duration) &&
        savedPosition > 0 &&
        savedPosition < player.duration - 3
      ) {
        player.currentTime = savedPosition;
      }
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Could not restore the playback position.",
      );
    }
  }, [currentPlayer, positionKey]);

  const handleVideoCanPlay = () => {
    const player = videoRef.current;
    setStreamStatus("available");
    setIsBuffering(false);
    if (player?.videoHeight) setVideoHeight(player.videoHeight);
    if (synchronizedPlayback && !synchronizedPlayback.playing) return;
    const sourceKey = positionKey ?? source.url;
    if (!player || autoplaySourceKey.current === sourceKey) return;
    autoplaySourceKey.current = sourceKey;
    if (!player.paused) return;
    void player.play().catch((caughtError: unknown) => {
      setError(
        caughtError instanceof Error
          ? `Video could not start automatically: ${caughtError.message}`
          : "Video could not start automatically. Try the play control.",
      );
    });
  };

  const emitPlaybackState = (
    player: HTMLVideoElement,
    force = false,
  ) => {
    if (!onPlaybackStateChange) return;
    const now = Date.now();
    if (!force && now - lastProjectorPlaybackSync.current < 1000) return;
    lastProjectorPlaybackSync.current = now;
    onPlaybackStateChange({
      position: player.currentTime,
      playing: !player.paused,
      playbackRate: player.playbackRate,
      serverTimestamp: now,
    });
  };

  useEffect(() => {
    const player = videoRef.current;
    if (!player || !synchronizedPlayback || source.element !== "video") return;

    const elapsed = synchronizedPlayback.playing
      ? Math.max(0, Date.now() - synchronizedPlayback.serverTimestamp) / 1000
      : 0;
    const targetPosition =
      synchronizedPlayback.position +
      elapsed * synchronizedPlayback.playbackRate;
    if (Math.abs(player.currentTime - targetPosition) > 0.75) {
      player.currentTime = targetPosition;
    }
    player.playbackRate = synchronizedPlayback.playbackRate;
    if (synchronizedPlayback.playing && player.paused) {
      void player.play().catch((caughtError: unknown) =>
        setError(
          caughtError instanceof Error
            ? `Synchronized playback could not start: ${caughtError.message}`
            : "Synchronized playback could not start. Tap play to continue.",
        ),
      );
    } else if (!synchronizedPlayback.playing && !player.paused) {
      player.pause();
    }
  }, [source.element, synchronizedPlayback]);

  const retryStream = () => {
    setError(null);
    setStreamStatus("connecting");
    setIsBuffering(true);
    setQualityOptions([]);
    setCurrentQuality(-1);
    setRetryKey((current) => current + 1);
  };

  const activeQualityOption = qualityOptions.find(
    (option) => option.index === currentQuality,
  );
  const qualityLabel =
    currentQuality >= 0 && activeQualityOption
      ? `${activeQualityOption.height}p`
      : videoHeight
        ? `${videoHeight}p`
        : "Auto";

  const captureVideoPoster = () => {
    const video = videoRef.current;
    if (
      source.thumbnailUrl ||
      !video ||
      video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA ||
      !video.videoWidth ||
      !video.videoHeight
    ) {
      return;
    }

    try {
      const sourceUrl = new URL(source.url, window.location.href);
      if (
        sourceUrl.origin !== window.location.origin &&
        sourceUrl.protocol !== "blob:"
      ) {
        return;
      }

      const canvas = document.createElement("canvas");
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const context = canvas.getContext("2d");
      if (!context) return;
      context.drawImage(video, 0, 0, canvas.width, canvas.height);
      setFramePoster(canvas.toDataURL("image/jpeg", 0.88));
    } catch (caughtError) {
      console.warn("Could not capture a video preview frame.", caughtError);
    }
  };

  const handleTimeUpdate = useCallback(() => {
    const player = currentPlayer();
    if (!player || !Number.isFinite(player.currentTime)) return;
    setCurrentTime(player.currentTime);
    if (Number.isFinite(player.duration)) setDuration(player.duration);
    if (!positionKey) return;
    if (
      player.currentTime < lastSavedPosition.current ||
      player.currentTime - lastSavedPosition.current >= 5
    ) {
      lastSavedPosition.current = player.currentTime;
      saveCurrentPosition();
    }
    syncNativePlayback();
  }, [currentPlayer, positionKey, saveCurrentPosition, syncNativePlayback]);

  const handlePause = useCallback(() => {
    setIsPlaying(false);
    syncNativePlayback(true, false);
    const player = currentPlayer();
    if (!player || !Number.isFinite(player.duration)) return;
    saveCurrentPosition();
  }, [currentPlayer, saveCurrentPosition, syncNativePlayback]);

  const showFeedback = (message: string) => {
    setGestureFeedback(message);
    if (feedbackTimer.current !== null) {
      window.clearTimeout(feedbackTimer.current);
    }
    feedbackTimer.current = window.setTimeout(
      () => setGestureFeedback(""),
      1200,
    );
  };

  const revealControls = () => {
    setControlsVisible(true);
    setControlsActivity((activity) => activity + 1);
  };

  const seekBy = (seconds: number) => {
    const player = currentPlayer();
    if (!player || !Number.isFinite(player.duration)) return;
    player.currentTime = Math.max(
      0,
      Math.min(player.duration, player.currentTime + seconds),
    );
    setCurrentTime(player.currentTime);
    showFeedback(`${seconds > 0 ? "+" : ""}${seconds}s`);
  };

  const togglePlayback = () => {
    const player = currentPlayer();
    if (!player) return;
    if (player.paused) {
      void player.play().catch((caughtError: unknown) => {
        setError(
          caughtError instanceof Error
            ? caughtError.message
            : "Playback could not be started.",
        );
      });
    } else {
      player.pause();
    }
  };

  const findLyrics = async () => {
    updateLyricsState({ open: true, error: null });
    if (trackLyrics || source.lyrics || lyricsLoading) return;

    lyricsRequest.current?.abort();
    const controller = new AbortController();
    lyricsRequest.current = controller;
    updateLyricsState({ open: true, loading: true });
    try {
      const result = await searchTrackLyrics(
        source.mediaInfo?.title ?? source.title,
        source.creator ?? source.mediaInfo?.creator ?? "",
        controller.signal,
      );
      if (controller.signal.aborted) return;
      updateLyricsState({
        lyrics: result,
        error: result ? null : "No lyrics were found for this song.",
      });
    } catch (caughtError) {
      if (controller.signal.aborted) return;
      updateLyricsState({
        error:
          caughtError instanceof Error
            ? caughtError.message
            : "Lyrics could not be searched right now.",
      });
    } finally {
      if (!controller.signal.aborted) {
        updateLyricsState({ loading: false });
        lyricsRequest.current = null;
      }
    }
  };

  const handleAudioSwipeStart = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (
      event.button !== 0 ||
      (event.target as HTMLElement).closest("[data-player-controls]")
    ) {
      return;
    }
    audioSwipe.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
    };
  };

  const handleAudioSwipeEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = audioSwipe.current;
    audioSwipe.current = null;
    if (!start || start.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - start.x;
    const deltaY = event.clientY - start.y;
    if (Math.abs(deltaX) < 60 || Math.abs(deltaX) < Math.abs(deltaY) * 1.25) {
      return;
    }
    event.preventDefault();
    onNavigateAudioTrack?.(deltaX < 0 ? 1 : -1);
  };

  const handleStageClick = (event: ReactMouseEvent<HTMLDivElement>) => {
    if (controlsLocked || Date.now() < ignoreClickUntil.current) return;
    if ((event.target as HTMLElement).closest("[data-player-controls]")) {
      return;
    }
    if (aspectMenuOpen || videoListOpen) {
      setAspectMenuOpen(false);
      setVideoListOpen(false);
      revealControls();
      return;
    }
    const stage = stageRef.current;
    if (!stage) return;
    const bounds = stage.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    const relativeX = event.clientX - bounds.left;
    const ratio = relativeX / bounds.width;
    const side: -1 | 0 | 1 = ratio < 0.3 ? -1 : ratio > 0.7 ? 1 : 0;
    const now = Date.now();
    if (
      lastTap.current &&
      now - lastTap.current.time < 320 &&
      lastTap.current.side === side
    ) {
      lastTap.current = null;
      if (side === 0) togglePlayback();
      else if (preferences.doubleTapToSeek) {
        seekBy(side * preferences.doubleTapSeekSeconds);
      }
      return;
    }
    lastTap.current = { time: now, side };
    revealControls();
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (controlsLocked) return;
    if ((event.target as HTMLElement).closest("[data-player-controls]")) return;
    revealControls();
    const stage = stageRef.current;
    if (!stage) return;
    const bounds = stage.getBoundingClientRect();
    activePointers.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });

    if (preferences.twoFingerZoom && activePointers.current.size === 2) {
      const points = Array.from(activePointers.current.values());
      const distance = Math.hypot(
        points[0].x - points[1].x,
        points[0].y - points[1].y,
      );
      pinch.current = { distance, scale: zoom };
      gesture.current = null;
      if (typeof event.currentTarget.setPointerCapture === "function") {
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      event.preventDefault();
      return;
    }
    if (activePointers.current.size > 1 || bounds.width <= 0) return;

    const positionRatio = (event.clientX - bounds.left) / bounds.width;
    let mode: GestureMode | null = null;
    let startValue = 0;
    if (positionRatio <= 0.18 && preferences.brightnessGestures) {
      mode = "brightness";
      startValue = brightness;
    } else if (positionRatio >= 0.82 && preferences.volumeGestures) {
      mode = "volume";
      startValue = isAndroid ? volume : (videoRef.current?.volume ?? volume);
    } else if (preferences.swipeToSeek) {
      mode = "seek";
      startValue = videoRef.current?.currentTime ?? currentTime;
    }
    if (!mode) return;
    gesture.current = {
      pointerId: event.pointerId,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      startValue,
    };
    if (typeof event.currentTarget.setPointerCapture === "function") {
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!activePointers.current.has(event.pointerId)) return;
    activePointers.current.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
    });

    if (pinch.current && activePointers.current.size === 2) {
      const points = Array.from(activePointers.current.values());
      const distance = Math.hypot(
        points[0].x - points[1].x,
        points[0].y - points[1].y,
      );
      if (pinch.current.distance > 0) {
        const nextZoom = Math.max(
          1,
          Math.min(
            3,
            pinch.current.scale * (distance / pinch.current.distance),
          ),
        );
        setZoom(nextZoom);
        showFeedback(`${Math.round(nextZoom * 100)}% zoom`);
      }
      event.preventDefault();
      return;
    }

    const activeGesture = gesture.current;
    const stage = stageRef.current;
    if (
      !activeGesture ||
      activeGesture.pointerId !== event.pointerId ||
      !stage
    ) {
      return;
    }
    const bounds = stage.getBoundingClientRect();
    if (bounds.width <= 0 || bounds.height <= 0) return;
    if (activeGesture.mode === "seek" && Number.isFinite(duration)) {
      const offset =
        ((event.clientX - activeGesture.startX) / bounds.width) * duration;
      const player = videoRef.current;
      if (player) {
        player.currentTime = Math.max(
          0,
          Math.min(duration, activeGesture.startValue + offset),
        );
        setCurrentTime(player.currentTime);
        showFeedback(formatTime(player.currentTime));
      }
    } else if (activeGesture.mode === "volume") {
      const nextVolume = Math.max(
        0,
        Math.min(
          1,
          activeGesture.startValue +
            (activeGesture.startY - event.clientY) / bounds.height,
        ),
      );
      updateVideoVolume(nextVolume);
      showFeedback(`Volume ${Math.round(nextVolume * 100)}%`);
    } else if (activeGesture.mode === "brightness") {
      const nextBrightness = Math.max(
        0.3,
        Math.min(
          1.5,
          activeGesture.startValue +
            (activeGesture.startY - event.clientY) / bounds.height,
        ),
      );
      setBrightness(nextBrightness);
      showFeedback(`Video brightness ${Math.round(nextBrightness * 100)}%`);
    }
    ignoreClickUntil.current = Date.now() + 350;
    event.preventDefault();
  };

  const handlePointerEnd = (event: ReactPointerEvent<HTMLDivElement>) => {
    activePointers.current.delete(event.pointerId);
    if (
      typeof event.currentTarget.hasPointerCapture === "function" &&
      event.currentTarget.hasPointerCapture(event.pointerId)
    ) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (activePointers.current.size < 2) pinch.current = null;
    if (
      gesture.current?.pointerId === event.pointerId ||
      activePointers.current.size === 0
    ) {
      gesture.current = null;
    }
  };

  const handleFullscreen = async () => {
    const playerRoot = playerRootRef.current;
    if (!playerRoot) return;
    try {
      const enabled = !isFullscreen;
      if (isAndroid) {
        await setNativeImmersiveMode(enabled);
        setIsFullscreen(enabled);
      } else if (document.fullscreenElement === playerRoot) {
        await document.exitFullscreen();
      } else {
        if (typeof playerRoot.requestFullscreen !== "function") {
          throw new Error("Fullscreen mode is unavailable on this device.");
        }
        await playerRoot.requestFullscreen();
      }
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : "Fullscreen mode is unavailable on this device.",
      );
    }
  };

  const handleOrientationLock = async () => {
    const stage = stageRef.current;
    if (!stage) return;
    if (isAndroid) {
      try {
        const locked = !orientationLocked;
        await setNativeOrientationLock(locked);
        orientationLockedRef.current = locked;
        setOrientationLocked(locked);
      } catch (caughtError) {
        setError(
          caughtError instanceof Error
            ? `Could not change screen orientation: ${caughtError.message}`
            : "Could not change screen orientation on this device.",
        );
      }
      return;
    }

    const orientation = window.screen.orientation;
    if (!orientation || typeof orientation.lock !== "function") {
      setError("Screen orientation locking is not supported on this device.");
      return;
    }
    try {
      if (orientationLocked) {
        orientation.unlock();
        orientationLockedRef.current = false;
        setOrientationLocked(false);
      } else {
        const playerRoot = playerRootRef.current;
        if (
          playerRoot &&
          document.fullscreenElement !== playerRoot &&
          typeof playerRoot.requestFullscreen === "function"
        ) {
          await playerRoot.requestFullscreen();
        }
        await orientation.lock("landscape");
        orientationLockedRef.current = true;
        setOrientationLocked(true);
      }
    } catch (caughtError) {
      try {
        orientation.unlock();
        orientationLockedRef.current = false;
      } catch (unlockError) {
        console.error(
          "Could not release screen orientation lock.",
          unlockError,
        );
      }
      setOrientationLocked(false);
      setError(
        caughtError instanceof Error
          ? `Orientation lock is unavailable: ${caughtError.message}`
          : "Orientation lock is unavailable on this device.",
      );
    }
  };

  useEffect(() => {
    const player =
      source.element === "audio" ? audioRef.current : videoRef.current;
    if (!player) return undefined;
    let active = true;
    let hls: import("hls.js").default | undefined;
    let usingNativeHls = false;
    let videoTrackTimeout: number | undefined;
    const videoPlayer =
      isAndroid && source.isHls && source.element === "video"
        ? videoRef.current
        : null;
    const canPlayNativeHls = Boolean(
      player.canPlayType("application/vnd.apple.mpegurl"),
    );
    setError(null);
    setIsPlaying(false);
    setStreamStatus("connecting");
    setIsBuffering(true);
    setVideoHeight(0);
    setQualityOptions([]);
    setCurrentQuality(-1);
    hlsInstanceRef.current = null;
    setFramePoster(null);
    autoplaySourceKey.current = null;
    resumedPositionKey.current = null;
    lastSavedPosition.current = 0;

    const clearPlayer = () => {
      active = false;
      saveCurrentPosition();
      hls?.destroy();
      if (hlsInstanceRef.current === hls) hlsInstanceRef.current = null;
      player.pause();
      player.removeAttribute("src");
      player.load();
    };

    const fallbackToNativeHls = () => {
      if (!active || !source.isHls || !canPlayNativeHls || usingNativeHls) {
        return false;
      }
      usingNativeHls = true;
      hls?.destroy();
      hls = undefined;
      hlsInstanceRef.current = null;
      player.pause();
      player.removeAttribute("src");
      player.load();
      player.src = source.url;
      player.load();
      return true;
    };

    const checkForVideoTrack = () => {
      if (videoTrackTimeout !== undefined) {
        window.clearTimeout(videoTrackTimeout);
      }
      videoTrackTimeout = window.setTimeout(() => {
        if (!active || !videoPlayer || videoPlayer.paused) return;
        if (videoPlayer.videoWidth > 0 && videoPlayer.videoHeight > 0) return;
        if (isAndroid && fallbackToNativeHls()) return;
        videoPlayer.pause();
        setStreamStatus("unavailable");
        setIsBuffering(false);
        setError(
          "This stream is playing audio but has no video track available to this device.",
        );
      }, 5_000);
    };

    videoPlayer?.addEventListener("playing", checkForVideoTrack);

    if (!source.isHls || source.element === "audio") {
      player.src = source.url;
      return () => {
        videoPlayer?.removeEventListener("playing", checkForVideoTrack);
        if (videoTrackTimeout !== undefined) {
          window.clearTimeout(videoTrackTimeout);
        }
        clearPlayer();
      };
    }

    if (canPlayNativeHls && !isAndroid) {
      player.src = source.url;
      return () => {
        videoPlayer?.removeEventListener("playing", checkForVideoTrack);
        if (videoTrackTimeout !== undefined) {
          window.clearTimeout(videoTrackTimeout);
        }
        clearPlayer();
      };
    }

    void import("hls.js")
      .then(({ default: Hls }) => {
        if (!active) return;
        if (!Hls.isSupported()) {
          if (canPlayNativeHls) {
            fallbackToNativeHls();
            return;
          }
          setStreamStatus("unavailable");
          setIsBuffering(false);
          setError("This device cannot play HLS/M3U8 streams in the browser.");
          return;
        }

        hls = new Hls();
        hlsInstanceRef.current = hls;
        hls.on(Hls.Events.MEDIA_ATTACHED, () => hls?.loadSource(source.url));
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (!active || !hls) return;
          setQualityOptions(
            hls.levels
              .map((level, index) => ({ index, height: level.height }))
              .filter((level) => level.height > 0),
          );
        });
        hls.on(Hls.Events.LEVEL_SWITCHED, (_event, data) => {
          if (!active) return;
          setCurrentQuality(data.level);
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!active || !data.fatal) return;
          if (isAndroid && fallbackToNativeHls()) return;
          setStreamStatus("unavailable");
          setIsBuffering(false);
          setError(
            "The stream could not be loaded. Check the URL, internet connection, and whether the stream allows cross-origin playback.",
          );
          hls?.destroy();
        });
        hls.attachMedia(player);
      })
      .catch(() => {
        if (!active) return;
        if (isAndroid && fallbackToNativeHls()) return;
        setStreamStatus("unavailable");
        setIsBuffering(false);
        setError("The HLS playback engine could not be loaded.");
      });

    return () => {
      videoPlayer?.removeEventListener("playing", checkForVideoTrack);
      if (videoTrackTimeout !== undefined) {
        window.clearTimeout(videoTrackTimeout);
      }
      clearPlayer();
    };
  }, [isAndroid, positionKey, retryKey, saveCurrentPosition, source]);

  useEffect(() => {
    const handleFullscreenChange = () => {
      const fullscreen = document.fullscreenElement === playerRootRef.current;
      if (!isAndroid) setIsFullscreen(fullscreen);
      if (!fullscreen && orientationLockedRef.current) {
        if (isAndroid) {
          void setNativeOrientationLock(false).catch((unlockError: unknown) => {
            console.error(
              "Could not release screen orientation lock.",
              unlockError,
            );
            setError("Could not release the screen orientation lock.");
          });
        } else {
          try {
            window.screen.orientation.unlock();
          } catch (unlockError) {
            console.error(
              "Could not release screen orientation lock.",
              unlockError,
            );
            setError("Could not release the screen orientation lock.");
          }
        }
        orientationLockedRef.current = false;
        setOrientationLocked(false);
      }
    };
    document.addEventListener("fullscreenchange", handleFullscreenChange);
    return () =>
      document.removeEventListener("fullscreenchange", handleFullscreenChange);
  }, [isAndroid]);

  useEffect(() => {
    if (!isAndroid || source.element !== "video") return undefined;

    let active = true;
    void setNativeImmersiveMode(true)
      .then(() => {
        if (active) setIsFullscreen(true);
      })
      .catch((caughtError: unknown) => {
        if (!active) return;
        setError(
          caughtError instanceof Error
            ? `Could not enter full screen: ${caughtError.message}`
            : "Could not enter full screen on this device.",
        );
      });

    return () => {
      active = false;
      void setNativeImmersiveMode(false).catch((caughtError: unknown) => {
        console.error("Could not restore Android system bars.", caughtError);
      });
      if (orientationLockedRef.current) {
        orientationLockedRef.current = false;
        void setNativeOrientationLock(false).catch((caughtError: unknown) => {
          console.error(
            "Could not release screen orientation lock.",
            caughtError,
          );
        });
      }
    };
  }, [isAndroid, source.element]);

  useEffect(() => {
    if (!controlsVisible || controlsLocked) return undefined;
    const timeout = window.setTimeout(() => setControlsVisible(false), 3500);
    return () => window.clearTimeout(timeout);
  }, [controlsActivity, controlsLocked, controlsVisible]);

  useEffect(
    () => () => {
      if (feedbackTimer.current !== null) {
        window.clearTimeout(feedbackTimer.current);
      }
      if (orientationLockedRef.current) {
        if (isAndroid) {
          void setNativeOrientationLock(false).catch((unlockError: unknown) => {
            console.error(
              "Could not release screen orientation lock.",
              unlockError,
            );
          });
        } else {
          try {
            window.screen.orientation.unlock();
          } catch (unlockError) {
            console.error(
              "Could not release screen orientation lock.",
              unlockError,
            );
          }
        }
      }
      if (document.fullscreenElement === playerRootRef.current) {
        void document.exitFullscreen().catch((fullscreenError: unknown) => {
          console.error(
            "Could not exit fullscreen when closing the player.",
            fullscreenError,
          );
        });
      }
    },
    [isAndroid],
  );

  const handleSeekChange = (event: ChangeEvent<HTMLInputElement>) => {
    const player = currentPlayer();
    if (!player) return;
    player.currentTime = Number(event.target.value);
    setCurrentTime(player.currentTime);
  };

  const handleVolumeChange = (event: ChangeEvent<HTMLInputElement>) => {
    const nextVolume = Number(event.target.value);
    const player = currentPlayer();
    if (source.element === "video") {
      updateVideoVolume(nextVolume);
    } else {
      if (player) player.volume = nextVolume;
      setVolume(nextVolume);
    }
  };

  const enableAudioBoost = async () => {
    const player = audioRef.current;
    if (!player) return;
    try {
      const context = audioContextRef.current ?? new window.AudioContext();
      audioContextRef.current = context;
      await context.resume();
      if (!audioSourceConnected.current) {
        const sourceNode = context.createMediaElementSource(player);
        const gain = context.createGain();
        sourceNode.connect(gain);
        gain.connect(context.destination);
        audioGainRef.current = gain;
        audioSourceConnected.current = true;
      }
      if (!audioGainRef.current) {
        throw new Error("The audio boost pipeline could not be initialized.");
      }
      audioGainRef.current.gain.value = preferences.audioBoostPercent / 100;
      setBoostEnabled(true);
      setError(null);
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? `Audio boost is unavailable: ${caughtError.message}`
          : "Audio boost is unavailable in this browser or for this media source.",
      );
    }
  };

  const cycleRepeatMode = () => {
    const modes = ["off", "one", "all"] as const;
    const index = modes.indexOf(preferences.repeatMode);
    updatePreferences({ repeatMode: modes[(index + 1) % modes.length] });
  };

  useEffect(() => {
    if (source.element === "video" && previousTitle.current !== source.title) {
      setTransitionTitle(source.title);
      const timeout = window.setTimeout(() => setTransitionTitle(""), 2200);
      previousTitle.current = source.title;
      return () => window.clearTimeout(timeout);
    }
    previousTitle.current = source.title;
    return undefined;
  }, [source.element, source.title]);

  useEffect(() => {
    if (
      source.element !== "audio" ||
      isAndroid ||
      !("mediaSession" in navigator)
    ) {
      return undefined;
    }
    const session = navigator.mediaSession;
    if (!session || typeof MediaMetadata === "undefined") return undefined;
    const player = audioRef.current;
    if (!player) return undefined;

    try {
      session.metadata = new MediaMetadata({
        title: source.mediaInfo?.title ?? source.title,
        artist: source.creator ?? source.mediaInfo?.creator ?? "",
        album: "MediaDock",
        artwork: source.thumbnailUrl
          ? [{ src: source.thumbnailUrl, sizes: "512x512" }]
          : undefined,
      });
      session.playbackState = isPlaying ? "playing" : "paused";
    } catch (caughtError) {
      console.warn("Could not update lock-screen media metadata.", caughtError);
    }

    const setAction = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null,
    ) => {
      try {
        session.setActionHandler(action, handler);
      } catch (caughtError) {
        console.info(
          `Media session action "${action}" is unavailable.`,
          caughtError,
        );
      }
    };
    const play = () => {
      void player
        .play()
        .catch((caughtError: unknown) =>
          setError(
            caughtError instanceof Error
              ? caughtError.message
              : "Playback could not be started from the lock screen.",
          ),
        );
    };
    setAction("play", play);
    setAction("pause", () => player.pause());
    if (onNavigateAudioTrack) {
      setAction("previoustrack", () => onNavigateAudioTrack(-1));
      setAction("nexttrack", () => onNavigateAudioTrack(1));
    }
    setAction("seekbackward", (details) => {
      const offset = details.seekOffset ?? preferences.doubleTapSeekSeconds;
      if (Number.isFinite(player.duration)) {
        player.currentTime = Math.max(0, player.currentTime - offset);
      }
    });
    setAction("seekforward", (details) => {
      const offset = details.seekOffset ?? preferences.doubleTapSeekSeconds;
      if (Number.isFinite(player.duration)) {
        player.currentTime = Math.min(
          player.duration,
          player.currentTime + offset,
        );
      }
    });
    setAction("seekto", (details) => {
      if (details.seekTime !== undefined && Number.isFinite(player.duration)) {
        player.currentTime = Math.max(
          0,
          Math.min(player.duration, details.seekTime),
        );
      }
    });

    return () => {
      for (const action of [
        "play",
        "pause",
        "previoustrack",
        "nexttrack",
        "seekbackward",
        "seekforward",
        "seekto",
      ] as const) {
        setAction(action, null);
      }
      session.playbackState = "none";
      session.metadata = null;
    };
  }, [
    isPlaying,
    onNavigateAudioTrack,
    preferences.doubleTapSeekSeconds,
    source.creator,
    source.element,
    source.mediaInfo,
    source.thumbnailUrl,
    source.title,
    isAndroid,
  ]);

  useEffect(() => {
    if (boostEnabled && audioGainRef.current) {
      audioGainRef.current.gain.value = preferences.audioBoostPercent / 100;
    }
  }, [boostEnabled, preferences.audioBoostPercent]);

  useEffect(
    () => () => {
      if (
        audioContextRef.current &&
        audioContextRef.current.state !== "closed"
      ) {
        void audioContextRef.current.close();
      }
    },
    [],
  );

  const audioElement =
    source.element === "audio" ? (
      <audio
        ref={audioRef}
        className="hidden"
        controls={false}
        loop={preferences.repeatMode === "one"}
        preload="metadata"
        aria-label={source.title}
        onCanPlay={() => {
          const player = audioRef.current;
          if (!player || !player.paused) return;
          void player
            .play()
            .catch((caughtError: unknown) =>
              setError(
                caughtError instanceof Error
                  ? `Audio could not start automatically: ${caughtError.message}`
                  : "Audio could not start automatically. Try the play control.",
              ),
            );
        }}
        onPlay={() => {
          setIsPlaying(true);
          syncNativePlayback(true, true);
        }}
        onLoadedMetadata={handleLoadedMetadata}
        onTimeUpdate={handleTimeUpdate}
        onPause={handlePause}
        onVolumeChange={(event) => setVolume(event.currentTarget.volume)}
        onEnded={() => {
          setIsPlaying(false);
          saveCurrentPosition(true);
          if (isAndroid) {
            void stopNativePlayback().catch((caughtError: unknown) => {
              console.error(
                "Could not stop Android background playback.",
                caughtError,
              );
            });
          }
          onAudioEnded?.();
        }}
        onError={() =>
          setError(getMediaPlaybackErrorMessage(audioRef.current?.error))
        }
      />
    ) : null;

  return (
    <div
      ref={playerRootRef}
      onPointerDownCapture={(event) => {
        if (
          source.element === "video" &&
          (event.target as HTMLElement).closest("[data-player-controls]")
        ) {
          revealControls();
        }
      }}
      onPointerMoveCapture={(event) => {
        if (
          source.element === "video" &&
          (event.target as HTMLElement).closest("[data-player-controls]")
        ) {
          revealControls();
        }
      }}
      className={
        source.element === "video"
          ? "fixed inset-0 z-[100] flex h-[100dvh] min-h-0 w-full flex-col overflow-hidden bg-black text-white"
          : audioExpanded
            ? "relative h-full min-h-0 w-full overflow-hidden"
            : audioDock
              ? "w-full"
              : "space-y-3"
      }
    >
      {source.element === "audio" ? (
        <>
          {audioElement}
          {audioExpanded && (
            <div className="relative flex h-full min-h-0 flex-col overflow-hidden bg-[#10100f] text-white">
              {source.thumbnailUrl && (
                <img
                  src={source.thumbnailUrl}
                  alt=""
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-0 size-full scale-110 object-cover opacity-25 blur-3xl"
                />
              )}
              <div className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/50 via-black/35 to-black/75" />
              <header className="relative z-10 flex items-center justify-between gap-3 px-4 pt-[max(1rem,env(safe-area-inset-top))] sm:px-7">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Minimize audio player"
                  onClick={onMinimizeAudio}
                  className="text-white hover:bg-white/10 hover:text-white"
                >
                  <ChevronDown />
                </Button>
                <div className="min-w-0 flex-1 text-center">
                  <p className="text-xs uppercase tracking-[0.18em] text-white/60">
                    Now playing
                  </p>
                </div>
                <div className="flex items-center">
                  {source.playbackId && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={
                        isFavorite
                          ? `Remove ${source.title} from favorites`
                          : `Add ${source.title} to favorites`
                      }
                      aria-pressed={isFavorite}
                      onClick={() => {
                        if (source.playbackId) {
                          toggleFavorite(source.playbackId);
                        }
                      }}
                      className="text-white hover:bg-white/10 hover:text-white"
                    >
                      <Heart
                        className={
                          isFavorite ? "fill-current text-rose-400" : ""
                        }
                      />
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={
                      lyricsOpen ? "Hide song lyrics" : "Search lyrics online"
                    }
                    aria-pressed={lyricsOpen}
                    onClick={() => {
                      if (lyricsOpen) updateLyricsState({ open: false });
                      else void findLyrics();
                    }}
                    className="text-white hover:bg-white/10 hover:text-white"
                  >
                    <Captions />
                  </Button>
                  <MediaPlayerActions source={source} />
                  {onClosePlayer && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Stop and close audio player"
                      onClick={onClosePlayer}
                      className="text-white hover:bg-white/10 hover:text-white"
                    >
                      <X />
                    </Button>
                  )}
                </div>
              </header>

              {audioQueueOpen && audioQueue.length > 0 && (
                <section
                  id="audio-play-queue"
                  aria-label="Audio play queue"
                  className="absolute inset-x-0 top-16 bottom-44 z-20 mx-3 flex flex-col overflow-hidden rounded-2xl border border-white/10 bg-black/65 p-3 shadow-2xl backdrop-blur-2xl sm:inset-x-auto sm:left-1/2 sm:w-[min(34rem,calc(100vw-2rem))] sm:-translate-x-1/2"
                >
                  <div className="flex items-center justify-between pb-2">
                    <div>
                      <h2 className="font-semibold">Up next</h2>
                      <p className="text-xs text-white/60">
                        {audioQueue.length} tracks
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Close audio queue"
                      onClick={() => setAudioQueueOpen(false)}
                      className="text-white hover:bg-white/10 hover:text-white"
                    >
                      <X />
                    </Button>
                  </div>
                  <div className="min-h-0 flex-1 space-y-1 overflow-y-auto">
                    {audioQueue.map((item) => {
                      const isCurrentTrack = item.id === source.playbackId;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-label={
                            item.creator
                              ? `${item.title} ${item.creator}`
                              : item.title
                          }
                          aria-current={isCurrentTrack ? "true" : undefined}
                          onClick={() => {
                            onSelectAudioTrack?.(item.id);
                            setAudioQueueOpen(false);
                          }}
                          className={`flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition-colors ${
                            isCurrentTrack
                              ? "bg-white/15 text-white"
                              : "text-white/85 hover:bg-white/10"
                          }`}
                        >
                          <MediaThumb
                            src={item.thumbnailUrl}
                            alt=""
                            kind="audio"
                            className="size-11 rounded-lg bg-white/10"
                            fit="contain"
                          />
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-sm font-medium">
                              {item.title}
                            </span>
                            <span className="block truncate text-xs text-white/60">
                              {item.creator}
                            </span>
                          </span>
                          {isCurrentTrack && (
                            <span className="text-xs text-primary">
                              Playing
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              <div
                className="relative z-10 flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden px-6 py-5"
                onPointerDown={handleAudioSwipeStart}
                onPointerUp={handleAudioSwipeEnd}
                onPointerCancel={() => {
                  audioSwipe.current = null;
                }}
                style={{ touchAction: "pan-y" }}
              >
                {lyricsOpen && lyricLines.length > 0 && (
                  <div
                    role="region"
                    aria-label="Song lyrics"
                    className="pointer-events-none absolute inset-0 z-0 overflow-hidden"
                    style={{
                      maskImage:
                        "linear-gradient(to bottom, transparent 0%, black 22%, black 75%, transparent 100%)",
                      WebkitMaskImage:
                        "linear-gradient(to bottom, transparent 0%, black 22%, black 75%, transparent 100%)",
                    }}
                  >
                    <div
                      ref={lyricsTrackRef}
                      className="absolute inset-x-0 top-1/2 will-change-transform"
                    >
                      {visibleLyricLines.map((line, index) => (
                        <p
                          key={`${lyricWindowStartIndex + index}-${line.time}`}
                          className="absolute inset-x-3 -translate-y-1/2 text-center text-base font-semibold leading-relaxed text-white/90 drop-shadow-lg sm:text-lg"
                          style={{ top: `${index * 2.8}rem` }}
                        >
                          {line.text}
                        </p>
                      ))}
                    </div>
                  </div>
                )}
                {lyricsOpen && lyricLines.length === 0 && (
                  <div
                    role="status"
                    className="absolute right-4 bottom-3 left-4 z-20 rounded-xl border border-white/10 bg-black/70 p-3 text-center text-sm text-white shadow-xl backdrop-blur"
                  >
                    {lyricsLoading ? (
                      "Searching for lyrics…"
                    ) : (
                      <>
                        <p>
                          {lyricsError ??
                            "No lyrics are available for this song yet."}
                        </p>
                        <a
                          href={`https://www.google.com/search?q=${encodeURIComponent(
                            `${source.mediaInfo?.title ?? source.title} ${source.creator ?? source.mediaInfo?.creator ?? ""} lyrics`,
                          )}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="mt-1 inline-block text-primary underline underline-offset-2"
                        >
                          Search the web for lyrics
                        </a>
                      </>
                    )}
                  </div>
                )}
                <MediaThumb
                  src={source.thumbnailUrl ?? ""}
                  alt={`${source.title} artwork`}
                  kind="audio"
                  className="relative z-10 size-[min(56dvh,78vw)] max-h-[min(56dvh,28rem)] max-w-[min(78vw,28rem)] rounded-2xl bg-transparent shadow-2xl sm:rounded-3xl"
                  fit="contain"
                />
                <div className="relative z-10 mt-5 w-full max-w-xl text-center">
                  <h1 className="truncate text-xl font-semibold sm:text-2xl">
                    {source.title}
                  </h1>
                  <p className="mt-1 truncate text-sm text-white/65">
                    {source.creator ??
                      source.mediaInfo?.creator ??
                      "Unknown artist"}
                  </p>
                </div>
              </div>

              <div className="relative z-10 mt-auto space-y-3 bg-black/20 px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))] backdrop-blur-xl sm:px-8">
                <div className="flex items-center gap-3 text-xs text-white/65">
                  <span className="w-10 text-right tabular-nums">
                    {formatTime(currentTime)}
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={Math.max(duration, 0.1)}
                    step={0.1}
                    value={Math.min(currentTime, duration || currentTime)}
                    aria-label="Seek audio"
                    disabled={!duration}
                    onChange={handleSeekChange}
                    className="min-w-0 flex-1 accent-primary"
                  />
                  <span className="w-10 tabular-nums">
                    {formatTime(duration)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Show audio queue"
                      aria-expanded={audioQueueOpen}
                      aria-controls="audio-play-queue"
                      disabled={!audioQueue.length || !onSelectAudioTrack}
                      onClick={() => setAudioQueueOpen((open) => !open)}
                      className="text-white hover:bg-white/10 hover:text-white"
                    >
                      <ListMusic />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={
                        preferences.shufflePlayback
                          ? "Turn shuffle off"
                          : "Turn shuffle on"
                      }
                      aria-pressed={preferences.shufflePlayback}
                      onClick={() =>
                        updatePreferences({
                          shufflePlayback: !preferences.shufflePlayback,
                        })
                      }
                      className="text-white hover:bg-white/10 hover:text-white"
                    >
                      <Shuffle
                        className={
                          preferences.shufflePlayback ? "text-primary" : ""
                        }
                      />
                    </Button>
                  </div>
                  <div className="flex items-center gap-3 sm:gap-6">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Previous audio track"
                      disabled={
                        !onNavigateAudioTrack ||
                        audioQueueIndex < 0 ||
                        (audioQueueIndex === 0 &&
                          preferences.repeatMode !== "all")
                      }
                      onClick={() => onNavigateAudioTrack?.(-1)}
                      className="text-white hover:bg-white/10 hover:text-white"
                    >
                      <SkipBack className="size-6" />
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      size="icon-lg"
                      aria-label={isPlaying ? "Pause audio" : "Play audio"}
                      onClick={togglePlayback}
                      className="rounded-full bg-white text-black hover:bg-white/85"
                    >
                      {isPlaying ? <Pause /> : <Play />}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="Next audio track"
                      disabled={
                        !onNavigateAudioTrack ||
                        audioQueueIndex < 0 ||
                        (audioQueueIndex >= audioQueue.length - 1 &&
                          preferences.repeatMode !== "all" &&
                          !preferences.shufflePlayback)
                      }
                      onClick={() => onNavigateAudioTrack?.(1)}
                      className="text-white hover:bg-white/10 hover:text-white"
                    >
                      <SkipForward className="size-6" />
                    </Button>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Repeat mode: ${preferences.repeatMode}`}
                    onClick={cycleRepeatMode}
                    className="text-white hover:bg-white/10 hover:text-white"
                  >
                    {preferences.repeatMode === "one" ? (
                      <Repeat1 className="text-primary" />
                    ) : (
                      <Repeat
                        className={
                          preferences.repeatMode === "all" ? "text-primary" : ""
                        }
                      />
                    )}
                  </Button>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-3 text-white/65">
                  <Volume2 className="size-4 shrink-0" />
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={volume}
                    aria-label="Audio volume"
                    onChange={handleVolumeChange}
                    className="w-32 max-w-[35vw] accent-primary"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={preferences.audioBoostPercent <= 100}
                    onClick={() => void enableAudioBoost()}
                    className="text-xs text-white/75 hover:bg-white/10 hover:text-white"
                  >
                    {boostEnabled
                      ? "Boost enabled"
                      : preferences.audioBoostPercent > 100
                        ? "Enable boost"
                        : "Set boost in Settings"}
                  </Button>
                </div>
              </div>
            </div>
          )}
          {!audioExpanded && (
            <div
              className={`w-full space-y-3 rounded-2xl border border-border/70 bg-card/60 p-3 shadow-xl backdrop-blur-xl sm:p-4 ${
                audioDock ? "" : "mx-auto max-w-3xl"
              }`}
            >
              <div className="flex items-center gap-3">
                {onExpandAudio && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Expand audio player"
                    onClick={onExpandAudio}
                  >
                    <Maximize />
                  </Button>
                )}
                <MediaThumb
                  src={source.thumbnailUrl ?? ""}
                  alt={`${source.title} artwork`}
                  kind="audio"
                  className="size-14 rounded-xl sm:size-16"
                  fit="contain"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold">{source.title}</p>
                  <p className="text-sm text-muted-foreground">
                    {audioQueueIndex >= 0
                      ? `Track ${audioQueueIndex + 1} of ${audioQueue.length}`
                      : "Audio track"}
                  </p>
                </div>
                {source.playbackId && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={
                      isFavorite
                        ? `Remove ${source.title} from favorites`
                        : `Add ${source.title} to favorites`
                    }
                    aria-pressed={isFavorite}
                    onClick={() => {
                      if (source.playbackId) toggleFavorite(source.playbackId);
                    }}
                  >
                    <Heart
                      className={isFavorite ? "fill-current text-rose-500" : ""}
                    />
                  </Button>
                )}
                <MediaPlayerActions
                  key={source.playbackId ?? source.url}
                  source={source}
                />
                {onClosePlayer && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Stop and close audio player"
                    onClick={onClosePlayer}
                  >
                    <X />
                  </Button>
                )}
              </div>
              {audioQueue.length > 0 && onSelectAudioTrack && (
                <div className="space-y-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-label="Show audio queue"
                    aria-expanded={audioQueueOpen}
                    aria-controls="audio-play-queue"
                    onClick={() => setAudioQueueOpen((open) => !open)}
                    className="gap-2"
                  >
                    <ListMusic />
                    Queue · {audioQueue.length}
                    <ChevronDown
                      className={`transition-transform ${
                        audioQueueOpen ? "rotate-180" : ""
                      }`}
                    />
                  </Button>
                  {audioQueueOpen && (
                    <div
                      id="audio-play-queue"
                      aria-label="Audio play queue"
                      className="max-h-44 space-y-1 overflow-y-auto rounded-xl border border-border/70 bg-background/50 p-1"
                    >
                      {audioQueue.map((item) => {
                        const isCurrentTrack = item.id === source.playbackId;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            aria-label={
                              item.creator
                                ? `${item.title} ${item.creator}`
                                : item.title
                            }
                            aria-current={isCurrentTrack ? "true" : undefined}
                            onClick={() => {
                              onSelectAudioTrack(item.id);
                              setAudioQueueOpen(false);
                            }}
                            className={`flex w-full items-center gap-3 rounded-lg px-2 py-1.5 text-left transition-colors ${
                              isCurrentTrack
                                ? "bg-primary/10 text-primary"
                                : "hover:bg-muted"
                            }`}
                          >
                            <MediaThumb
                              src={item.thumbnailUrl}
                              alt=""
                              kind="audio"
                              className="size-10 rounded-md"
                            />
                            <span className="min-w-0 flex-1">
                              <span className="block truncate text-sm font-medium">
                                {item.title}
                              </span>
                              <span className="block truncate text-xs text-muted-foreground">
                                {item.creator}
                              </span>
                            </span>
                            {isCurrentTrack && (
                              <Play className="size-4 shrink-0" />
                            )}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <span className="w-10 text-right tabular-nums">
                  {formatTime(currentTime)}
                </span>
                <input
                  type="range"
                  min={0}
                  max={Math.max(duration, 0.1)}
                  step={0.1}
                  value={Math.min(currentTime, duration || currentTime)}
                  aria-label="Seek audio"
                  disabled={!duration}
                  onChange={handleSeekChange}
                  className="min-w-0 flex-1 accent-primary"
                />
                <span className="w-10 tabular-nums">
                  {formatTime(duration)}
                </span>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Previous audio track"
                    disabled={
                      !onNavigateAudioTrack ||
                      audioQueueIndex < 0 ||
                      (audioQueueIndex === 0 &&
                        preferences.repeatMode !== "all")
                    }
                    onClick={() => onNavigateAudioTrack?.(-1)}
                  >
                    <SkipBack />
                  </Button>
                  <Button
                    type="button"
                    variant="default"
                    size="icon"
                    aria-label={isPlaying ? "Pause audio" : "Play audio"}
                    onClick={togglePlayback}
                  >
                    {isPlaying ? <Pause /> : <Play />}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Next audio track"
                    disabled={
                      !onNavigateAudioTrack ||
                      audioQueueIndex < 0 ||
                      (audioQueueIndex >= audioQueue.length - 1 &&
                        preferences.repeatMode !== "all" &&
                        !preferences.shufflePlayback)
                    }
                    onClick={() => onNavigateAudioTrack?.(1)}
                  >
                    <SkipForward />
                  </Button>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={
                      preferences.shufflePlayback
                        ? "Turn shuffle off"
                        : "Turn shuffle on"
                    }
                    aria-pressed={preferences.shufflePlayback}
                    onClick={() =>
                      updatePreferences({
                        shufflePlayback: !preferences.shufflePlayback,
                      })
                    }
                  >
                    <Shuffle
                      className={
                        preferences.shufflePlayback ? "text-primary" : ""
                      }
                    />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Repeat mode: ${preferences.repeatMode}`}
                    onClick={cycleRepeatMode}
                  >
                    {preferences.repeatMode === "one" ? (
                      <Repeat1 className="text-primary" />
                    ) : (
                      <Repeat
                        className={
                          preferences.repeatMode === "all" ? "text-primary" : ""
                        }
                      />
                    )}
                  </Button>
                </div>
              </div>
              <div className="space-y-2 border-t border-border pt-3">
                <div className="flex items-center justify-between gap-3">
                  <label htmlFor="audio-output-volume" className="text-sm">
                    Volume
                  </label>
                  <input
                    id="audio-output-volume"
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={volume}
                    aria-label="Audio volume"
                    onChange={handleVolumeChange}
                    className="w-36 accent-primary"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm">Audio boost</p>
                    <p className="text-xs text-muted-foreground">
                      {boostEnabled
                        ? `${preferences.audioBoostPercent}% gain`
                        : "Optional processing; may be unavailable for some sources."}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant={boostEnabled ? "secondary" : "outline"}
                    size="sm"
                    disabled={preferences.audioBoostPercent <= 100}
                    onClick={() => void enableAudioBoost()}
                  >
                    {boostEnabled
                      ? "Boost enabled"
                      : preferences.audioBoostPercent > 100
                        ? `Enable up to ${preferences.audioBoostPercent}%`
                        : "Set boost in Settings"}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">
                  Saved audio delay: {preferences.audioDelayMs} ms. A standalone
                  track has no separate video track to synchronize.
                </p>
                <p className="text-xs text-muted-foreground">
                  {supportsMediaSession
                    ? isAndroid
                      ? "Android notification and lock-screen controls are available while audio plays."
                      : "Lock-screen controls use Media Session. Background playback may still be limited by the device OS."
                    : "Lock-screen controls are unavailable in this browser. Background playback depends on device OS support."}
                </p>
              </div>
              {favoriteError && (
                <p role="alert" className="text-sm text-destructive">
                  {favoriteError}
                </p>
              )}
            </div>
          )}
        </>
      ) : (
        <>
          <div
            ref={stageRef}
            className="absolute inset-0 overflow-hidden bg-black"
            style={{ touchAction: "none" }}
            onClick={handleStageClick}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerEnd}
            onPointerCancel={handlePointerEnd}
          >
            <video
              ref={videoRef}
              controls={false}
              autoPlay={!synchronizedPlayback || synchronizedPlayback.playing}
              loop={preferences.repeatMode === "one"}
              playsInline
              preload="metadata"
              poster={source.thumbnailUrl || framePoster || BLACK_VIDEO_POSTER}
              aria-label={source.title}
              onPlay={() => {
                setIsPlaying(true);
                revealControls();
                if (videoRef.current) emitPlaybackState(videoRef.current, true);
              }}
              onPlaying={(event) => {
                setStreamStatus("available");
                setIsBuffering(false);
                if (event.currentTarget.videoHeight) {
                  setVideoHeight(event.currentTarget.videoHeight);
                }
              }}
              onLoadStart={() => {
                setStreamStatus("connecting");
                setIsBuffering(true);
              }}
              onWaiting={() => setIsBuffering(true)}
              onStalled={() => setIsBuffering(true)}
              onPause={() => {
                handlePause();
                if (videoRef.current) emitPlaybackState(videoRef.current, true);
              }}
              onCanPlay={handleVideoCanPlay}
              onLoadedData={captureVideoPoster}
              onLoadedMetadata={handleLoadedMetadata}
              onTimeUpdate={(event) => {
                handleTimeUpdate();
                emitPlaybackState(event.currentTarget);
              }}
              onSeeked={(event) => emitPlaybackState(event.currentTarget, true)}
              onVolumeChange={(event) => {
                if (!isAndroid) setVolume(event.currentTarget.volume);
              }}
              onEnded={() => {
                setIsPlaying(false);
                saveCurrentPosition(true);
              }}
              onError={() => {
                setStreamStatus("unavailable");
                setIsBuffering(false);
                setError(getMediaPlaybackErrorMessage(videoRef.current?.error));
              }}
              className="absolute inset-0 h-full w-full bg-black"
              data-video-background="black"
              style={{
                backgroundColor: "#000",
                objectFit:
                  aspect === "fill"
                    ? "cover"
                    : aspect === "original"
                      ? "none"
                      : "contain",
                transform: `scale(${zoom})`,
                filter: `brightness(${brightness})`,
              }}
            />
            {streamStatus === "connecting" || isBuffering ? (
              <div
                role="status"
                className="pointer-events-none absolute inset-0 z-10 grid place-items-center bg-black/35 px-5 text-center"
              >
                <div className="flex flex-col items-center gap-3">
                  <LoaderCircle className="size-10 animate-spin text-primary" />
                  <p className="text-sm text-white/80">
                    {streamStatus === "connecting"
                      ? `Connecting to ${source.title}...`
                      : `Buffering ${source.title}...`}
                  </p>
                </div>
              </div>
            ) : streamStatus === "unavailable" ? (
              <div
                role="status"
                className="absolute inset-0 z-10 grid place-items-center bg-black/70 px-5 text-center"
              >
                <div className="flex max-w-sm flex-col items-center gap-3">
                  <p className="font-semibold">Channel unavailable</p>
                  <p className="text-sm text-white/70">
                    This channel could not be reached or played. Check the
                    stream link or try again.
                  </p>
                  <Button type="button" onClick={retryStream}>
                    Retry channel
                  </Button>
                </div>
              </div>
            ) : null}
            {gestureFeedback && (
              <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center">
                <span className="rounded-full bg-black/70 px-4 py-2 text-sm font-medium text-white">
                  {gestureFeedback}
                </span>
              </div>
            )}
            {!controlsLocked ? (
              <>
                <div
                  data-player-controls
                  className={`absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-2 bg-gradient-to-b from-black/80 via-black/45 to-transparent px-3 pt-[max(env(safe-area-inset-top),0.75rem)] pb-8 transition-opacity ${
                    controlsVisible
                      ? "opacity-100"
                      : "pointer-events-none opacity-0"
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    {onClosePlayer && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Close video player"
                        onClick={onClosePlayer}
                        className="shrink-0 rounded-full bg-black/45 text-white backdrop-blur-md hover:bg-white/20 hover:text-white"
                      >
                        <ChevronDown />
                      </Button>
                    )}
                    <div className="relative">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Video display mode: ${aspect === "fit" ? "Fit screen" : aspect === "fill" ? "Full screen" : "Original size"}`}
                        aria-expanded={aspectMenuOpen}
                        onClick={() => {
                          setAspectMenuOpen((open) => !open);
                          setVideoListOpen(false);
                          revealControls();
                        }}
                        className="max-w-36 gap-1 rounded-full border border-white/15 bg-black/45 text-white backdrop-blur-md hover:bg-white/20 hover:text-white"
                      >
                        <span className="truncate">
                          {aspect === "fit"
                            ? "Fit screen"
                            : aspect === "fill"
                              ? "Full screen"
                              : "Original size"}
                        </span>
                        <ChevronDown className="size-3.5 shrink-0" />
                      </Button>
                      {aspectMenuOpen && (
                        <div
                          role="menu"
                          aria-label="Video display mode"
                          className="absolute top-11 left-0 z-30 min-w-44 rounded-xl border border-white/10 bg-background/95 p-1 text-foreground shadow-xl backdrop-blur-xl"
                        >
                          {(
                            [
                              ["fit", "Fit screen"],
                              ["fill", "Full screen"],
                              ["original", "Original size"],
                            ] as const
                          ).map(([value, label]) => (
                            <button
                              key={value}
                              type="button"
                              role="menuitemradio"
                              aria-checked={aspect === value}
                              onClick={() => {
                                setAspect(value);
                                setAspectMenuOpen(false);
                                revealControls();
                              }}
                              className="flex w-full items-center justify-between gap-4 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-muted"
                            >
                              {label}
                              {aspect === value && (
                                <Check className="size-4 text-primary" />
                              )}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label="Channel information"
                      aria-expanded={infoOpen}
                      onClick={() => {
                        setInfoOpen((open) => !open);
                        setQualityMenuOpen(false);
                        revealControls();
                      }}
                      className="gap-1 rounded-full border border-white/15 bg-black/45 text-white backdrop-blur-md hover:bg-white/20 hover:text-white"
                    >
                      <Info className="size-4" />
                      Info
                    </Button>
                    <div className="relative">
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Stream quality: ${qualityLabel}`}
                        aria-expanded={qualityMenuOpen}
                        disabled={!source.isHls || qualityOptions.length === 0}
                        onClick={() => {
                          setQualityMenuOpen((open) => !open);
                          setInfoOpen(false);
                          revealControls();
                        }}
                        className="gap-1 rounded-full border border-white/15 bg-black/45 text-white backdrop-blur-md hover:bg-white/20 hover:text-white"
                      >
                        <span>{qualityLabel}</span>
                        {qualityOptions.length > 0 && (
                          <ChevronDown className="size-3.5" />
                        )}
                      </Button>
                      {qualityMenuOpen && source.isHls && (
                        <div
                          role="menu"
                          aria-label="Stream quality"
                          className="absolute top-11 left-0 z-30 min-w-32 rounded-xl border border-white/10 bg-background/95 p-1 text-foreground shadow-xl backdrop-blur-xl"
                        >
                          <button
                            type="button"
                            role="menuitemradio"
                            aria-checked={currentQuality === -1}
                            onClick={() => {
                              if (hlsInstanceRef.current) {
                                hlsInstanceRef.current.currentLevel = -1;
                                setCurrentQuality(-1);
                              }
                              setQualityMenuOpen(false);
                              revealControls();
                            }}
                            className="flex w-full items-center justify-between gap-4 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-muted"
                          >
                            Auto
                            {currentQuality === -1 && (
                              <Check className="size-4 text-primary" />
                            )}
                          </button>
                          {qualityOptions
                            .filter(
                              (option, index, options) =>
                                options.findIndex(
                                  (candidate) =>
                                    candidate.height === option.height,
                                ) === index,
                            )
                            .map((option) => (
                              <button
                                key={`${option.index}-${option.height}`}
                                type="button"
                                role="menuitemradio"
                                aria-checked={currentQuality === option.index}
                                disabled={
                                  !source.isHls || qualityOptions.length === 0
                                }
                                onClick={() => {
                                  if (hlsInstanceRef.current) {
                                    hlsInstanceRef.current.currentLevel =
                                      option.index;
                                    setCurrentQuality(option.index);
                                  }
                                  setQualityMenuOpen(false);
                                  revealControls();
                                }}
                                className="flex w-full items-center justify-between gap-4 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-muted disabled:opacity-50"
                              >
                                {option.height}p
                                {currentQuality === option.index && (
                                  <Check className="size-4 text-primary" />
                                )}
                              </button>
                            ))}
                        </div>
                      )}
                    </div>
                    {infoOpen && (
                      <div
                        role="dialog"
                        aria-label="Channel information"
                        className="absolute top-14 left-12 z-30 w-[min(20rem,calc(100vw-6rem))] rounded-xl border border-white/10 bg-background/95 p-3 text-sm text-foreground shadow-xl backdrop-blur-xl"
                      >
                        <p className="font-semibold">{source.title}</p>
                        {source.channelGroup && (
                          <p className="mt-1 text-muted-foreground">
                            Group: {source.channelGroup}
                          </p>
                        )}
                        {channelNumber && (
                          <p className="mt-1 text-muted-foreground">
                            Channel: {channelNumber}
                          </p>
                        )}
                        <p className="mt-1 text-muted-foreground">
                          Status:{" "}
                          {streamStatus === "available"
                            ? "Available"
                            : streamStatus === "unavailable"
                              ? "Unavailable"
                              : "Connecting"}
                        </p>
                      </div>
                    )}
                    {streamStatus === "available" && (
                      <span
                        role="status"
                        className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300/25 bg-emerald-400/10 px-2.5 py-1 text-xs text-emerald-200"
                      >
                        <span className="size-1.5 rounded-full bg-emerald-400" />
                        Available
                      </span>
                    )}
                    {videoQueue.length > 0 && onSelectVideoTrack && (
                      <div className="relative min-w-0">
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label="Open video list"
                          aria-expanded={videoListOpen}
                          onClick={() => {
                            setVideoListOpen((open) => !open);
                            setAspectMenuOpen(false);
                            revealControls();
                          }}
                          className="max-w-44 gap-1 rounded-full border border-white/15 bg-black/45 text-white backdrop-blur-md hover:bg-white/20 hover:text-white"
                        >
                          <ListVideo className="size-4 shrink-0" />
                          <span className="truncate">
                            {source.title || "Videos"}
                          </span>
                          <ChevronDown className="size-3.5 shrink-0" />
                        </Button>
                        {videoListOpen && (
                          <div
                            role="menu"
                            aria-label="Video list"
                            className="absolute top-11 left-0 z-30 max-h-[55dvh] w-[min(22rem,calc(100vw-2rem))] overflow-y-auto rounded-xl border border-white/10 bg-background/95 p-1 text-foreground shadow-xl backdrop-blur-xl"
                          >
                            {videoQueue.map((item) => (
                              <button
                                key={item.id}
                                type="button"
                                role="menuitemradio"
                                aria-checked={item.id === source.playbackId}
                                onClick={() => {
                                  onSelectVideoTrack(item.id);
                                  setVideoListOpen(false);
                                  revealControls();
                                }}
                                className="flex w-full items-center gap-3 rounded-lg px-2 py-2 text-left hover:bg-muted"
                              >
                                <span className="grid size-12 shrink-0 place-items-center overflow-hidden rounded-md bg-muted">
                                  {item.thumbnailUrl ? (
                                    <img
                                      src={item.thumbnailUrl}
                                      alt=""
                                      className="size-full object-cover"
                                    />
                                  ) : (
                                    <ListVideo className="size-5 text-muted-foreground" />
                                  )}
                                </span>
                                <span className="min-w-0 flex-1 truncate text-sm">
                                  {item.title}
                                </span>
                                {item.id === source.playbackId && (
                                  <Check className="size-4 shrink-0 text-primary" />
                                )}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1 rounded-full border border-white/10 bg-black/45 p-1 text-white shadow-lg backdrop-blur-md">
                    {channelNumber && (
                      <span className="px-1 text-center leading-tight sm:px-2">
                        <span className="block text-[10px] text-white/55">
                          CH
                        </span>
                        <span className="text-sm font-semibold tabular-nums">
                          {channelNumber}
                        </span>
                      </span>
                    )}
                    {videoQueueIndex >= 0 && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={
                          nextVideoItem
                            ? `Play next video: ${nextVideoItem.title}`
                            : "No next video"
                        }
                        disabled={
                          !onNavigateVideoTrack ||
                          (videoQueueIndex >= videoQueue.length - 1 &&
                            preferences.repeatMode !== "all" &&
                            !preferences.shufflePlayback)
                        }
                        onClick={() => onNavigateVideoTrack?.(1)}
                        className="text-white hover:bg-white/20 hover:text-white"
                      >
                        <SkipForward />
                      </Button>
                    )}
                    <MediaPlayerActions
                      key={source.playbackId ?? source.url}
                      source={source}
                      onPlayAsAudio={onPlayAsAudio}
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={
                        orientationLocked
                          ? "Unlock screen orientation"
                          : "Rotate screen and lock landscape"
                      }
                      title="Landscape lock follows the device sensor where supported."
                      onClick={() => void handleOrientationLock()}
                      className="text-white hover:bg-white/20 hover:text-white"
                    >
                      <RotateCw />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={
                        isFullscreen ? "Exit fullscreen" : "Enter fullscreen"
                      }
                      onClick={() => void handleFullscreen()}
                      className="text-white hover:bg-white/20 hover:text-white"
                    >
                      {isFullscreen ? <Minimize /> : <Maximize />}
                    </Button>
                  </div>
                </div>
                {transitionTitle && (
                  <div className="pointer-events-none absolute inset-x-4 top-1/2 z-20 -translate-y-1/2 text-center">
                    <span className="rounded-full border border-white/10 bg-black/65 px-4 py-2 text-sm font-medium text-white shadow-lg backdrop-blur-md">
                      Now playing: {transitionTitle}
                    </span>
                  </div>
                )}
              </>
            ) : (
              <div data-player-controls className="absolute top-3 right-3 z-30">
                <Button
                  type="button"
                  variant="secondary"
                  size="icon"
                  aria-label="Unlock video controls"
                  onClick={() => {
                    setControlsLocked(false);
                    revealControls();
                  }}
                >
                  <Unlock />
                </Button>
              </div>
            )}
          </div>
          {!controlsLocked && (
            <section
              data-player-controls
              className={`absolute inset-x-0 bottom-0 z-20 space-y-3 bg-gradient-to-t from-black/90 via-black/65 to-transparent px-4 pt-12 pb-[max(env(safe-area-inset-bottom),0.75rem)] text-white transition-opacity sm:px-7 ${
                controlsVisible
                  ? "opacity-100"
                  : "pointer-events-none opacity-0"
              }`}
            >
              <div className="flex min-w-0 items-center justify-between gap-3">
                <div className="min-w-0">
                  <h2 className="truncate text-lg font-bold sm:text-xl">
                    {source.title}
                  </h2>
                  <p className="mt-0.5 truncate text-sm text-white/65">
                    {source.creator || "Video"}
                  </p>
                </div>
                {onToggleChannelFavorite && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={
                      isChannelFavorite
                        ? `Remove ${source.title} from favorites`
                        : `Add ${source.title} to favorites`
                    }
                    aria-pressed={isChannelFavorite}
                    onClick={onToggleChannelFavorite}
                    className="shrink-0 rounded-full bg-black/35 text-white hover:bg-white/15 hover:text-white"
                  >
                    <Heart
                      className={
                        isChannelFavorite
                          ? "favorite-pop fill-current text-rose-400"
                          : ""
                      }
                    />
                  </Button>
                )}
              </div>

              <div className="flex items-center gap-3 text-xs text-white/75">
                <span className="w-10 shrink-0 tabular-nums">
                  {formatTime(currentTime)}
                </span>
                <input
                  type="range"
                  min={0}
                  max={Math.max(duration, 0.1)}
                  step={0.1}
                  value={Math.min(currentTime, duration || currentTime)}
                  aria-label="Seek video"
                  disabled={!duration}
                  onChange={handleSeekChange}
                  className="min-w-0 flex-1 accent-primary"
                />
                <span className="w-10 shrink-0 text-right tabular-nums">
                  {formatTime(duration)}
                </span>
              </div>

              <div className="flex items-center justify-between gap-1 rounded-2xl border border-white/10 bg-black/35 px-2 py-1 shadow-xl backdrop-blur-md">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={
                    preferences.shufflePlayback
                      ? "Turn shuffle off"
                      : "Turn shuffle on"
                  }
                  aria-pressed={preferences.shufflePlayback}
                  onClick={() =>
                    updatePreferences({
                      shufflePlayback: !preferences.shufflePlayback,
                    })
                  }
                  className="text-white hover:bg-white/10 hover:text-white"
                >
                  <Shuffle
                    className={
                      preferences.shufflePlayback ? "text-primary" : ""
                    }
                  />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Previous video"
                  disabled={!onNavigateVideoTrack || videoQueueIndex <= 0}
                  onClick={() => onNavigateVideoTrack?.(-1)}
                  className="text-white hover:bg-white/10 hover:text-white"
                >
                  <SkipBack className="size-6" />
                </Button>
                <Button
                  type="button"
                  variant="default"
                  size="icon-lg"
                  aria-label={isPlaying ? "Pause video" : "Play video"}
                  onClick={togglePlayback}
                  className="size-14 rounded-full bg-primary text-primary-foreground shadow-lg hover:bg-primary/90"
                >
                  {isPlaying ? (
                    <Pause className="size-7 fill-current" />
                  ) : (
                    <Play className="size-7 fill-current" />
                  )}
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Next video"
                  disabled={
                    !onNavigateVideoTrack ||
                    (videoQueueIndex >= videoQueue.length - 1 &&
                      preferences.repeatMode !== "all" &&
                      !preferences.shufflePlayback)
                  }
                  onClick={() => onNavigateVideoTrack?.(1)}
                  className="text-white hover:bg-white/10 hover:text-white"
                >
                  <SkipForward className="size-6" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Repeat mode: ${preferences.repeatMode}`}
                  onClick={cycleRepeatMode}
                  className="text-white hover:bg-white/10 hover:text-white"
                >
                  {preferences.repeatMode === "one" ? (
                    <Repeat1 className="text-primary" />
                  ) : (
                    <Repeat
                      className={
                        preferences.repeatMode === "all" ? "text-primary" : ""
                      }
                    />
                  )}
                </Button>
              </div>

              <div className="flex items-center justify-between gap-2 rounded-xl border border-white/10 bg-black/30 px-2 py-1 backdrop-blur-md">
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Seek backward ${preferences.doubleTapSeekSeconds} seconds`}
                    onClick={() => seekBy(-preferences.doubleTapSeekSeconds)}
                    className="text-white hover:bg-white/10 hover:text-white"
                  >
                    <RotateCcw />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Seek forward ${preferences.doubleTapSeekSeconds} seconds`}
                    onClick={() => seekBy(preferences.doubleTapSeekSeconds)}
                    className="text-white hover:bg-white/10 hover:text-white"
                  >
                    <RotateCw />
                  </Button>
                </div>
                <div className="flex min-w-0 items-center gap-2">
                  {volume > 0 ? (
                    <Volume2 className="size-4 shrink-0" />
                  ) : (
                    <VolumeX className="size-4 shrink-0" />
                  )}
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.01}
                    value={volume}
                    aria-label="Video volume"
                    onChange={handleVolumeChange}
                    className="w-20 accent-primary sm:w-28"
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Reset video zoom"
                    onClick={() => setZoom(1)}
                    className="text-white hover:bg-white/10 hover:text-white"
                  >
                    <span className="text-xs">{Math.round(zoom * 100)}%</span>
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="Lock video controls"
                    aria-pressed={controlsLocked}
                    onClick={() => setControlsLocked(true)}
                    className="text-white hover:bg-white/10 hover:text-white"
                  >
                    <Lock />
                  </Button>
                </div>
              </div>
            </section>
          )}
        </>
      )}
      {source.element === "audio" && (
        <p className="sr-only">
          This link appears to be audio; use the player controls to listen.
        </p>
      )}
      {error && (
        <p
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
        >
          {error}
        </p>
      )}
    </div>
  );
}
