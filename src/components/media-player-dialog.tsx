import { useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { ArrowLeft } from "lucide-react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { errorMessage } from "@/services/errors.ts";
import { registerAndroidBackHandler } from "@/lib/back-navigation.ts";
import { getServices, type MediaQueueItem } from "@/services/index.ts";
import MediaPlayer from "@/components/media-player.tsx";
import { Button } from "@/components/ui/button.tsx";
import { usePlaybackPreferences } from "@/hooks/use-playback-preferences.ts";
import type { MediaPlaybackSource } from "@/services/types.ts";

export default function MediaPlayerDialog({
  source,
  audioQueue,
  videoQueue,
  resolveQueueItem,
  onClose,
}: {
  source: MediaPlaybackSource;
  audioQueue?: MediaQueueItem[];
  videoQueue?: MediaQueueItem[];
  resolveQueueItem?: (
    item: MediaQueueItem,
  ) => Promise<MediaPlaybackSource | null> | MediaPlaybackSource | null;
  onClose: () => void;
}) {
  const [currentSource, setCurrentSource] = useState(source);
  const { preferences } = usePlaybackPreferences();
  const closeRef = useRef(onClose);
  const queueRequestId = useRef(0);
  useEffect(() => {
    closeRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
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
  }, []);

  useEffect(
    () => () => {
      queueRequestId.current += 1;
      if (currentSource.isObjectUrl) URL.revokeObjectURL(currentSource.url);
    },
    [currentSource.isObjectUrl, currentSource.url],
  );

  const selectQueueItem = async (item: MediaQueueItem) => {
    const requestId = ++queueRequestId.current;
    try {
      const next = resolveQueueItem
        ? await resolveQueueItem(item)
        : await getServices().fileSystem.openFile(
            item.id,
            item.filename,
            item.filePath || undefined,
          );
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

  return createPortal(
    <div
      className={`fixed inset-0 z-[100] flex flex-col ${
        currentSource.element === "video"
          ? "bg-black p-0"
          : "bg-background p-3 sm:p-5"
      }`}
      role="dialog"
      aria-modal="true"
      aria-label={`${currentSource.element === "video" ? "Watching" : "Playing"} ${currentSource.title}`}
    >
      {currentSource.element === "audio" && (
        <header className="flex w-full items-center justify-between gap-3 pb-3">
          <div className="min-w-0">
            <p className="text-xs text-muted-foreground">Now playing</p>
            <h2 className="truncate font-display text-lg font-semibold">
              {currentSource.title}
            </h2>
          </div>
          <Button
            type="button"
            variant="outline"
            className="shrink-0 gap-2"
            onClick={onClose}
          >
            <ArrowLeft />
            Back to app
          </Button>
        </header>
      )}
      <main
        className={`flex min-h-0 w-full flex-1 ${
          currentSource.element === "video"
            ? "items-stretch justify-center overflow-hidden"
            : "items-center justify-center overflow-auto"
        }`}
      >
        <div
          className={`flex w-full items-center justify-center ${
            currentSource.element === "video" ? "h-full" : ""
          }`}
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
            onPlayAsAudio={() =>
              setCurrentSource((current) =>
                current.element === "video"
                  ? { ...current, element: "audio" }
                  : current,
              )
            }
          />
        </div>
      </main>
    </div>,
    document.body,
  );
}
