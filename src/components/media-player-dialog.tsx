import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Capacitor } from "@capacitor/core";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { errorMessage } from "@/services/errors.ts";
import { registerAndroidBackHandler } from "@/lib/back-navigation.ts";
import type { MediaQueueItem } from "@/services/index.ts";
import { openLibraryMedia } from "@/services/library-playback.ts";
import MediaPlayer from "@/components/media-player.tsx";
import { Button } from "@/components/ui/button.tsx";
import { usePlaybackPreferences } from "@/hooks/use-playback-preferences.ts";
import type { MediaPlaybackSource } from "@/services/types.ts";
import {
  clearAudioPlayerSession,
  getAudioPlayerSession,
  setAudioPlayerSession,
  subscribeToAudioPlayerSession,
} from "@/components/media-player-session.ts";

type MediaPlayerDialogProps = {
  source: MediaPlaybackSource;
  audioQueue?: MediaQueueItem[];
  videoQueue?: MediaQueueItem[];
  resolveQueueItem?: (
    item: MediaQueueItem,
  ) => Promise<MediaPlaybackSource | null> | MediaPlaybackSource | null;
  onClose: () => void;
  persistentAudio?: boolean;
  audioExpanded?: boolean;
  onMinimizeAudio?: () => void;
  onExpandAudio?: () => void;
  isChannelFavorite?: boolean;
  onToggleChannelFavorite?: () => void;
  channelNumber?: string;
};

export default function MediaPlayerDialog(props: MediaPlayerDialogProps) {
  const {
    source,
    audioQueue,
    videoQueue,
    resolveQueueItem,
    persistentAudio = false,
  } = props;

  useEffect(() => {
    if (persistentAudio || source.element !== "audio") return;
    setAudioPlayerSession({
      source,
      audioQueue,
      videoQueue,
      resolveQueueItem,
    });
  }, [audioQueue, persistentAudio, resolveQueueItem, source, videoQueue]);

  if (!persistentAudio && source.element === "audio") return null;
  return (
    <MediaPlayerDialogContent
      key={`${source.playbackId ?? source.url}:${source.element}`}
      {...props}
      persistentAudio={persistentAudio}
    />
  );
}

export function PersistentAudioPlayer() {
  const session = useSyncExternalStore(
    subscribeToAudioPlayerSession,
    getAudioPlayerSession,
    getAudioPlayerSession,
  );
  const [collapsedSessionKey, setCollapsedSessionKey] = useState<string | null>(
    null,
  );
  const sessionKey = session?.source.playbackId ?? session?.source.url;
  const expanded =
    sessionKey !== undefined && sessionKey !== collapsedSessionKey;

  if (!session) return null;
  return (
    <MediaPlayerDialog
      key={session.source.playbackId ?? session.source.url}
      {...session}
      onClose={clearAudioPlayerSession}
      audioExpanded={expanded}
      onMinimizeAudio={() => setCollapsedSessionKey(sessionKey ?? null)}
      onExpandAudio={() => setCollapsedSessionKey(null)}
      persistentAudio
    />
  );
}

function MediaPlayerDialogContent({
  source,
  audioQueue,
  videoQueue,
  resolveQueueItem,
  onClose,
  persistentAudio,
  audioExpanded = false,
  onMinimizeAudio,
  onExpandAudio,
  isChannelFavorite,
  onToggleChannelFavorite,
  channelNumber,
}: MediaPlayerDialogProps) {
  const [currentSource, setCurrentSource] = useState(source);
  const [audioPromoted, setAudioPromoted] = useState(false);
  const { preferences } = usePlaybackPreferences();
  const closeRef = useRef(onClose);
  const queueRequestId = useRef(0);
  const promotedAudioRef = useRef(false);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (persistentAudio) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeRef.current();
    };
    window.addEventListener("keydown", onKeyDown);

    const removeBackHandler =
      Capacitor.getPlatform() === "android"
        ? registerAndroidBackHandler(() => {
            closeRef.current();
            return true;
          })
        : undefined;

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKeyDown);
      removeBackHandler?.();
    };
  }, [persistentAudio, source.element]);

  useEffect(
    () => () => {
      queueRequestId.current += 1;
      if (currentSource.isObjectUrl && !promotedAudioRef.current) {
        URL.revokeObjectURL(currentSource.url);
      }
    },
    [currentSource.isObjectUrl, currentSource.url],
  );

  const selectQueueItem = async (item: MediaQueueItem) => {
    const requestId = ++queueRequestId.current;
    try {
      const next = resolveQueueItem
        ? await resolveQueueItem(item)
        : await openLibraryMedia(item);
      if (!next) {
        if (requestId !== queueRequestId.current) return;
        toast.error(`Could not open "${item.title}".`);
        return;
      }
      if (requestId !== queueRequestId.current) {
        if (next.isObjectUrl) URL.revokeObjectURL(next.url);
        return;
      }
      if (next.element !== item.kind) {
        if (next.isObjectUrl) URL.revokeObjectURL(next.url);
        toast.error(
          `"${item.title}" was opened with an unexpected media type.`,
        );
        return;
      }
      const nextSource = {
        ...next,
        title: item.title,
        playbackId: item.id,
        sourceUrl: item.sourceUrl,
        creator: item.creator,
        thumbnailUrl: item.thumbnailUrl,
        localFileDetails: item.localFileDetails,
      };
      setCurrentSource(nextSource);
    } catch (error) {
      if (requestId !== queueRequestId.current) return;
      toast.error(errorMessage(error, `Could not open "${item.title}".`));
    }
  };

  const selectAudioTrack = (itemId: string) => {
    const item = audioQueue?.find((track) => track.id === itemId);
    if (item?.kind === "audio") void selectQueueItem(item);
  };

  const selectVideoTrack = (itemId: string) => {
    const item = videoQueue?.find((track) => track.id === itemId);
    if (item?.kind === "video") void selectQueueItem(item);
  };

  const navigateAudioTrack = (direction: -1 | 1) => {
    if (!audioQueue?.length || currentSource.element !== "audio") return;
    const currentIndex = audioQueue.findIndex(
      (item) => item.id === currentSource.playbackId,
    );
    if (currentIndex < 0) return;

    let nextIndex = currentIndex + direction;
    if (
      direction === 1 &&
      preferences.shufflePlayback &&
      audioQueue.length > 1
    ) {
      const candidates = audioQueue
        .map((_, index) => index)
        .filter((index) => index !== currentIndex);
      nextIndex = candidates[Math.floor(Math.random() * candidates.length)];
    } else if (nextIndex < 0 || nextIndex >= audioQueue.length) {
      if (preferences.repeatMode !== "all") return;
      nextIndex = (nextIndex + audioQueue.length) % audioQueue.length;
    }
    const nextItem = audioQueue[nextIndex];
    if (nextItem) void selectQueueItem(nextItem);
  };

  const navigateVideoTrack = (direction: -1 | 1) => {
    if (!videoQueue?.length || currentSource.element !== "video") return;
    const currentIndex = videoQueue.findIndex(
      (item) => item.id === currentSource.playbackId,
    );
    if (currentIndex < 0) return;
    let nextIndex = currentIndex + direction;
    if (
      direction === 1 &&
      preferences.shufflePlayback &&
      videoQueue.length > 1
    ) {
      const candidates = videoQueue
        .map((_, index) => index)
        .filter((index) => index !== currentIndex);
      nextIndex = candidates[Math.floor(Math.random() * candidates.length)];
    } else if (nextIndex < 0 || nextIndex >= videoQueue.length) {
      if (preferences.repeatMode !== "all") return;
      nextIndex = (nextIndex + videoQueue.length) % videoQueue.length;
    }
    const nextItem = videoQueue[nextIndex];
    if (nextItem) void selectQueueItem(nextItem);
  };

  const handleAudioEnded = () => {
    if (preferences.repeatMode === "all") navigateAudioTrack(1);
  };

  const playAsAudio = () => {
    if (currentSource.element !== "video") return;
    const audioSource = { ...currentSource, element: "audio" as const };
    if (persistentAudio) {
      setCurrentSource(audioSource);
      return;
    }
    promotedAudioRef.current = true;
    setAudioPlayerSession({
      source: audioSource,
      audioQueue,
      videoQueue,
      resolveQueueItem,
    });
    setAudioPromoted(true);
  };

  if (audioPromoted) return null;

  return createPortal(
    <div
      className={
        persistentAudio
          ? audioExpanded
            ? "fixed inset-0 z-[100] flex h-[100dvh] flex-col overflow-hidden bg-background text-foreground"
            : "fixed inset-x-0 bottom-0 z-[100] max-h-[55dvh] overflow-y-auto border border-b-0 border-border/70 bg-background/70 p-3 pb-[max(1rem,env(safe-area-inset-bottom))] text-foreground shadow-2xl backdrop-blur-2xl sm:bottom-4 sm:left-1/2 sm:right-auto sm:w-[min(44rem,calc(100vw-2rem))] sm:-translate-x-1/2 sm:rounded-2xl sm:border-b"
          : `fixed inset-0 z-[100] flex flex-col ${
              currentSource.element === "video"
                ? "bg-black p-0"
                : "bg-background p-3 sm:p-5"
            }`
      }
      role={persistentAudio ? "region" : "dialog"}
      aria-modal={persistentAudio ? undefined : true}
      aria-label={`${currentSource.element === "video" ? "Watching" : "Playing"} ${currentSource.title}`}
    >
      {currentSource.element === "audio" && !persistentAudio && (
        <header className="flex w-full items-center justify-between gap-3 pb-3">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">Now playing</p>
            <h2 className="truncate font-display text-lg font-semibold">
              {currentSource.title}
            </h2>
          </div>
          <Button
            type="button"
            variant="ghost"
            className="shrink-0 gap-2"
            onClick={onClose}
          >
            Back to app
          </Button>
        </header>
      )}
      <main
        className={
          persistentAudio && audioExpanded
            ? "flex min-h-0 w-full flex-1"
            : persistentAudio
              ? "w-full"
              : `flex min-h-0 w-full flex-1 ${
                  currentSource.element === "video"
                    ? "items-stretch justify-center overflow-hidden"
                    : "items-center justify-center overflow-auto"
                }`
        }
      >
        <div
          className={
            persistentAudio && audioExpanded
              ? "flex h-full min-h-0 w-full"
              : persistentAudio
                ? "w-full"
                : `flex w-full items-center justify-center ${
                    currentSource.element === "video" ? "h-full" : ""
                  }`
          }
        >
          <MediaPlayer
            source={currentSource}
            audioQueue={audioQueue}
            videoQueue={videoQueue}
            onSelectAudioTrack={selectAudioTrack}
            onSelectVideoTrack={selectVideoTrack}
            onNavigateAudioTrack={navigateAudioTrack}
            onNavigateVideoTrack={navigateVideoTrack}
            onAudioEnded={handleAudioEnded}
            onClosePlayer={onClose}
            onPlayAsAudio={playAsAudio}
            onMinimizeAudio={onMinimizeAudio}
            onExpandAudio={onExpandAudio}
            isChannelFavorite={isChannelFavorite}
            onToggleChannelFavorite={onToggleChannelFavorite}
            channelNumber={channelNumber ?? currentSource.channelNumber}
            audioExpanded={persistentAudio && audioExpanded}
            audioDock={persistentAudio && !audioExpanded}
          />
        </div>
      </main>
    </div>,
    document.body,
  );
}
