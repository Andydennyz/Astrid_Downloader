import { useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { Film, LoaderCircle, Upload } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import MediaThumb from "@/components/media-thumb.tsx";
import { formatBytes, formatDuration } from "@/lib/format.ts";
import {
  listDeviceMedia,
  requestDeviceMediaAccess,
  type DeviceMediaItem,
} from "@/services/device-media.ts";
import type { VideoUploadSource } from "@/services/types.ts";
export type { VideoUploadSource } from "@/services/types.ts";

export type VideoCardOption = {
  id: string;
  title: string;
  creator: string;
  thumbnailUrl: string;
  durationSec: number;
  sizeBytes: number;
};

const INITIAL_VIDEO_CARD_COUNT = 36;
const VIDEO_CARD_BATCH_SIZE = 36;

export function VideoCardGrid({
  items,
  selectedId,
  onSelect,
  disabled = false,
}: {
  items: VideoCardOption[];
  selectedId: string;
  onSelect: (id: string) => void;
  disabled?: boolean;
}) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [visibleCount, setVisibleCount] = useState(INITIAL_VIDEO_CARD_COUNT);

  useEffect(() => {
    const root = gridRef.current;
    const sentinel = root?.querySelector("[data-video-grid-sentinel]");
    if (!root || !sentinel || visibleCount >= items.length) return;
    if (typeof IntersectionObserver === "undefined") return;

    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisibleCount((current) =>
            Math.min(current + VIDEO_CARD_BATCH_SIZE, items.length),
          );
        }
      },
      { root, rootMargin: "160px" },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [items.length, visibleCount]);

  return (
    <div
      ref={gridRef}
      className="grid max-h-[440px] grid-cols-2 gap-3 overflow-y-auto overscroll-y-contain sm:grid-cols-3"
    >
      {items.slice(0, visibleCount).map((item) => {
        const selected = item.id === selectedId;
        return (
          <button
            key={item.id}
            type="button"
            aria-pressed={selected}
            onClick={() => onSelect(item.id)}
            disabled={disabled}
            className={`overflow-hidden rounded-xl border text-left transition-colors disabled:cursor-not-allowed disabled:opacity-60 ${
              selected
                ? "border-primary ring-2 ring-primary/30"
                : "border-border hover:border-primary/60"
            }`}
          >
            <MediaThumb
              src={item.thumbnailUrl}
              alt={`${item.title} thumbnail`}
              kind="video"
              className="w-full"
              badge={formatDuration(item.durationSec)}
            />
            <div className="p-2.5">
              <p className="truncate text-sm font-medium">{item.title}</p>
              <p className="truncate text-xs text-muted-foreground">
                {item.creator} · {formatBytes(item.sizeBytes)}
              </p>
            </div>
          </button>
        );
      })}
      {visibleCount < items.length && (
        <button
          type="button"
          data-video-grid-sentinel
          onClick={() =>
            setVisibleCount((current) =>
              Math.min(current + VIDEO_CARD_BATCH_SIZE, items.length),
            )
          }
          className="col-span-full min-h-11 text-sm text-muted-foreground"
        >
          Show more videos
        </button>
      )}
    </div>
  );
}

export function VideoUploadPicker({
  value,
  onChange,
  disabled = false,
  label = "Choose a video",
}: {
  value: VideoUploadSource | null;
  onChange: (source: VideoUploadSource | null) => void;
  disabled?: boolean;
  label?: string;
}) {
  const isAndroid = Capacitor.getPlatform() === "android";
  const [deviceVideos, setDeviceVideos] = useState<DeviceMediaItem[]>([]);
  const [deviceOffset, setDeviceOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadDeviceVideos = async (append = false) => {
    setLoading(true);
    setError(null);
    try {
      if (!append) {
        const access = await requestDeviceMediaAccess();
        if (!access.videoGranted) {
          throw new Error(
            "Allow MediaDock access to device videos to continue.",
          );
        }
      }
      const page = await listDeviceMedia({
        kind: "video",
        offset: append ? deviceOffset : 0,
        limit: 30,
        sort: "newest",
      });
      setDeviceVideos((current) =>
        append ? [...current, ...page.items] : page.items,
      );
      setDeviceOffset(page.nextOffset);
      setHasMore(page.hasMore);
    } catch (reason) {
      setError(
        reason instanceof Error
          ? reason.message
          : "Could not load device videos.",
      );
    } finally {
      setLoading(false);
    }
  };

  const chooseDeviceVideo = (item: DeviceMediaItem) => {
    if (!item.nativeUri) {
      setError("This device video is no longer available.");
      return;
    }
    onChange({
      kind: "device",
      uri: item.nativeUri,
      filename: item.filename,
      sizeBytes: item.sizeBytes,
    });
    setError(null);
  };

  return (
    <div className="space-y-3 rounded-2xl border border-border bg-background/50 p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">{label}</p>
          <p className="truncate text-sm text-muted-foreground">
            {value
              ? `${value.filename} · ${formatBytes(value.sizeBytes)}`
              : "Select a video to continue"}
          </p>
        </div>
        <label className="inline-flex cursor-pointer items-center rounded-xl border border-border px-3 py-2 text-sm font-medium hover:bg-muted has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60">
          <Upload className="mr-2 size-4" />
          Browse files
          <input
            type="file"
            accept="video/*,.3gp,.avi,.m4v,.mkv,.mov,.mp4,.mpeg,.mpg,.ts,.webm"
            className="sr-only"
            disabled={disabled}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              if (file) {
                setError(null);
                onChange({
                  kind: "file",
                  file,
                  filename: file.name,
                  sizeBytes: file.size,
                });
              }
              event.currentTarget.value = "";
            }}
          />
        </label>
      </div>

      {isAndroid && (
        <div className="space-y-3 border-t border-border pt-3">
          {deviceVideos.length === 0 ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => void loadDeviceVideos()}
              disabled={loading || disabled}
            >
              {loading ? (
                <LoaderCircle className="mr-2 size-4 animate-spin" />
              ) : (
                <Film className="mr-2 size-4" />
              )}
              Show videos on this device
            </Button>
          ) : (
            <>
              <VideoCardGrid
                items={deviceVideos.map((item) => ({
                  ...item,
                  id: item.nativeUri ?? item.id,
                }))}
                selectedId={value?.kind === "device" ? value.uri : ""}
                onSelect={(id) => {
                  const item = deviceVideos.find(
                    (video) => video.nativeUri === id,
                  );
                  if (item) chooseDeviceVideo(item);
                }}
                disabled={disabled}
              />
              {hasMore && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void loadDeviceVideos(true)}
                  disabled={loading || disabled}
                >
                  {loading && (
                    <LoaderCircle className="mr-2 size-4 animate-spin" />
                  )}
                  Load more videos
                </Button>
              )}
            </>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
