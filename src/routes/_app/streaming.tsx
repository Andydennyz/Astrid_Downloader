import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Capacitor } from "@capacitor/core";
import { LoaderCircle, MonitorPlay, Play, Radio } from "lucide-react";
import MediaPlayerDialog from "@/components/media-player-dialog.tsx";
import { VideoCardGrid } from "@/components/media/video-picker.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { PageContainer, Panel, PanelHeader } from "@/components/layout.tsx";
import { useDownloads } from "@/hooks/use-downloads.ts";
import { useLibrary } from "@/hooks/use-media-data.ts";
import { formatBytes, STATUS_LABEL } from "@/lib/format.ts";
import {
  MAX_MEDIA_UPLOAD_BYTES,
  MAX_MEDIA_UPLOAD_LABEL,
} from "@/lib/media-upload.ts";
import { errorMessage } from "@/services/errors.ts";
import {
  getServices,
  type DownloadJob,
  type MediaPlaybackSource,
} from "@/services/index.ts";
import {
  listDeviceMedia,
  requestDeviceMediaAccess,
  type DeviceMediaItem,
} from "@/services/device-media.ts";
import {
  NATIVE_DOCUMENTS_MODE,
  requestNativeDownloadAccess,
} from "@/services/device-storage.ts";

export const Route = createFileRoute("/_app/streaming")({
  head: () => ({ meta: [{ title: "HLS Streaming · MediaDock" }] }),
  component: HlsStreamingPage,
});

function isHlsJob(job: DownloadJob) {
  return job.request.selection.operation === "hls-streaming";
}

function HlsStreamingPage() {
  const { jobs, refresh } = useDownloads();
  const isAndroid = Capacitor.getPlatform() === "android";
  const libraryQuery = useLibrary({ kind: "video" });
  const [videoSource, setVideoSource] = useState<"library" | "device">(
    "library",
  );
  const [selectedItemId, setSelectedItemId] = useState("");
  const [selectedDeviceUri, setSelectedDeviceUri] = useState("");
  const [deviceVideos, setDeviceVideos] = useState<DeviceMediaItem[]>([]);
  const [deviceOffset, setDeviceOffset] = useState(0);
  const [deviceHasMore, setDeviceHasMore] = useState(false);
  const [deviceLoading, setDeviceLoading] = useState(false);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [deviceStreams, setDeviceStreams] = useState<
    Record<string, { libraryId: string; job: DownloadJob }>
  >({});
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [submittedJob, setSubmittedJob] = useState<DownloadJob | null>(null);
  const [playbackSource, setPlaybackSource] =
    useState<MediaPlaybackSource | null>(null);
  const [streamUnavailable, setStreamUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const videos = libraryQuery.data ?? [];
  const selectedLibraryItem =
    videos.find((item) => item.id === selectedItemId) ?? videos[0];
  const selectedDeviceItem =
    deviceVideos.find((item) => item.nativeUri === selectedDeviceUri) ??
    deviceVideos[0];
  const selectedDeviceStream = selectedDeviceItem
    ? deviceStreams[selectedDeviceItem.nativeUri ?? selectedDeviceItem.id]
    : undefined;
  const selectedVideo =
    videoSource === "device" ? selectedDeviceItem : selectedLibraryItem;
  const selectedFilePath =
    videoSource === "library" ? selectedLibraryItem?.filePath : undefined;
  const selectedLibraryId =
    videoSource === "library"
      ? selectedLibraryItem?.id
      : selectedDeviceStream?.libraryId;
  const hlsJobs = useMemo(
    () =>
      jobs
        .filter(isHlsJob)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
    [jobs],
  );
  const selectedJob = selectedLibraryId
    ? (hlsJobs.find(
        (job) => job.request.selection.sourceLibraryId === selectedLibraryId,
      ) ??
      (submittedJob?.request.selection.sourceLibraryId === selectedLibraryId
        ? submittedJob
        : selectedDeviceStream?.job))
    : undefined;
  const activeJob =
    hlsJobs.find((job) => job.id === activeJobId) ??
    (submittedJob?.id === activeJobId ? submittedJob : null);
  const isProcessing =
    selectedJob?.status === "queued" ||
    selectedJob?.status === "downloading" ||
    selectedJob?.status === "processing";
  const isPaused = selectedJob?.status === "paused";
  const selectedSizeBytes =
    videoSource === "device"
      ? selectedDeviceItem?.sizeBytes
      : selectedLibraryItem?.sizeBytes;
  const uploadIsAllowed =
    selectedSizeBytes !== undefined &&
    selectedSizeBytes > 0 &&
    selectedSizeBytes <= MAX_MEDIA_UPLOAD_BYTES;
  const isUploadingDeviceSource =
    videoSource === "device" ||
    (videoSource === "library" &&
      !!selectedLibraryItem &&
      !selectedLibraryItem.filePath);

  const loadDeviceVideos = async (append = false) => {
    setDeviceLoading(true);
    setDeviceError(null);
    try {
      if (!append) {
        const access = await requestDeviceMediaAccess();
        if (!access.videoGranted) {
          throw new Error(
            "Allow MediaDock access to device videos to choose a video.",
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
      setDeviceHasMore(page.hasMore);
    } catch (reason) {
      setDeviceError(
        errorMessage(reason, "Could not load videos from device storage."),
      );
    } finally {
      setDeviceLoading(false);
    }
  };

  const prepareStream = async () => {
    const hasSelection =
      videoSource === "library" ? !!selectedLibraryItem : !!selectedDeviceItem;
    if (
      !hasSelection ||
      uploading ||
      isProcessing ||
      (selectedJob?.status === "completed" && !streamUnavailable) ||
      isPaused
    ) {
      return;
    }
    if (isUploadingDeviceSource && !uploadIsAllowed) {
      setError(
        `Choose a device video no larger than ${MAX_MEDIA_UPLOAD_LABEL}.`,
      );
      return;
    }

    setUploading(true);
    setUploadProgress(0);
    setError(null);
    try {
      const services = getServices();
      if (!(await services.connectivity.checkBackend())) {
        throw new Error(
          "The backend is unavailable. Check your connection and try again.",
        );
      }

      if (videoSource === "library" && !selectedLibraryItem?.filePath) {
        let folderName = await services.fileSystem.getFolderName();
        if (!folderName) folderName = await services.fileSystem.chooseFolder();
        if (!folderName) {
          throw new Error(
            "Choose a download folder in Settings before uploading this video.",
          );
        }
        if (folderName === NATIVE_DOCUMENTS_MODE) {
          await requestNativeDownloadAccess();
        }
      }

      const job =
        videoSource === "device" && selectedDeviceItem
          ? await services.library.prepareHlsFromDevice(
              {
                id: selectedDeviceItem.id,
                uri: selectedDeviceItem.nativeUri ?? selectedDeviceItem.uri,
                filename: selectedDeviceItem.filename,
                title: selectedDeviceItem.title,
                creator: selectedDeviceItem.creator,
                durationSec: selectedDeviceItem.durationSec,
              },
              setUploadProgress,
            )
          : selectedLibraryItem
            ? await services.library.prepareHls(
                selectedLibraryItem,
                setUploadProgress,
              )
            : null;
      if (!job) return;
      setStreamUnavailable(false);
      setSubmittedJob(job);
      setActiveJobId(job.id);
      if (videoSource === "device" && selectedDeviceItem) {
        const libraryId = job.request.selection.sourceLibraryId;
        if (!libraryId) {
          throw new Error(
            "The backend did not return the device video's HLS library identifier.",
          );
        }
        setDeviceStreams((current) => ({
          ...current,
          [selectedDeviceItem.nativeUri ?? selectedDeviceItem.id]: {
            libraryId,
            job,
          },
        }));
      }
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason, "Could not prepare this HLS stream."));
    } finally {
      setUploading(false);
    }
  };

  const playStream = async () => {
    if (!selectedLibraryId) return;
    setError(null);
    try {
      const source =
        await getServices().library.getHlsPlaybackSource(selectedLibraryId);
      setStreamUnavailable(false);
      setPlaybackSource({
        ...source,
        creator:
          videoSource === "device"
            ? (selectedDeviceItem?.creator ?? "")
            : (selectedLibraryItem?.creator ?? ""),
        thumbnailUrl:
          videoSource === "device"
            ? (selectedDeviceItem?.thumbnailUrl ?? "")
            : (selectedLibraryItem?.thumbnailUrl ?? ""),
        playbackId: selectedLibraryId,
      });
    } catch (reason) {
      setStreamUnavailable(true);
      setError(errorMessage(reason, "Could not open this HLS stream."));
    }
  };

  const resumeStream = async () => {
    if (!selectedJob || selectedJob.status !== "paused") return;
    setError(null);
    try {
      const job = await getServices().downloads.resume(selectedJob.id);
      setSubmittedJob(job);
      setActiveJobId(job.id);
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason, "Could not resume HLS preparation."));
    }
  };

  return (
    <PageContainer className="mx-auto flex max-w-[1080px] flex-col gap-5">
      <div>
        <p className="text-sm text-muted-foreground">
          Prepare adaptive video streams on the MediaDock server
        </p>
        <h2 className="font-display text-2xl font-semibold tracking-tight">
          HLS Streaming
        </h2>
        <p className="mt-1 max-w-3xl text-sm text-muted-foreground">
          MediaDock creates a private, cached HLS stream with renditions up to
          1080p. Backend-stored videos are processed directly; device-only
          videos are uploaded first.
        </p>
      </div>

      <Panel>
        <PanelHeader
          title="Prepare a video stream"
          description="HLS renditions are generated once in a background job and reused for later playback."
        />
        <div className="space-y-5 px-5 pb-5">
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant={videoSource === "library" ? "default" : "outline"}
              onClick={() => {
                setVideoSource("library");
                setStreamUnavailable(false);
                setError(null);
              }}
              disabled={uploading}
            >
              MediaDock downloads
            </Button>
            {isAndroid && (
              <Button
                type="button"
                variant={videoSource === "device" ? "default" : "outline"}
                onClick={() => {
                  setVideoSource("device");
                  setStreamUnavailable(false);
                  setError(null);
                  if (deviceVideos.length === 0) void loadDeviceVideos();
                }}
                disabled={uploading || deviceLoading}
              >
                Device storage
              </Button>
            )}
          </div>

          {videoSource === "library" && libraryQuery.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(libraryQuery.error, "Could not load your videos.")}
            </p>
          ) : videoSource === "device" && deviceError ? (
            <p role="alert" className="text-sm text-destructive">
              {deviceError}
            </p>
          ) : videoSource === "device" &&
            deviceLoading &&
            deviceVideos.length === 0 ? (
            <p className="py-4 text-center text-sm text-muted-foreground">
              Loading videos from device storage…
            </p>
          ) : videoSource === "library" && libraryQuery.isLoading ? (
            <p className="py-4 text-center text-sm text-muted-foreground">
              Loading your MediaDock videos…
            </p>
          ) : videoSource === "device" && deviceVideos.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
              No videos were found in device storage.
            </p>
          ) : videoSource === "library" && videos.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
              Download a video first; it will appear here.
            </p>
          ) : (
            <>
              <VideoCardGrid
                items={
                  videoSource === "device"
                    ? deviceVideos.map((item) => ({
                        ...item,
                        id: item.nativeUri ?? item.id,
                      }))
                    : videos
                }
                selectedId={
                  videoSource === "device"
                    ? (selectedDeviceItem?.nativeUri ?? "")
                    : (selectedLibraryItem?.id ?? "")
                }
                onSelect={(id) => {
                  if (videoSource === "device") {
                    const item = deviceVideos.find(
                      (video) => (video.nativeUri ?? video.id) === id,
                    );
                    setSelectedDeviceUri(item?.nativeUri ?? item?.id ?? id);
                  } else {
                    setSelectedItemId(id);
                  }
                  setStreamUnavailable(false);
                  setError(null);
                }}
                disabled={uploading}
              />

              {videoSource === "device" && deviceHasMore && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void loadDeviceVideos(true)}
                  disabled={deviceLoading || uploading}
                >
                  {deviceLoading && (
                    <LoaderCircle className="mr-2 size-4 animate-spin" />
                  )}
                  Load more device videos
                </Button>
              )}

              {selectedVideo && (
                <div className="flex items-center gap-3 rounded-xl border border-border bg-background/50 p-3">
                  <img
                    src={selectedVideo.thumbnailUrl}
                    alt=""
                    className="aspect-video w-28 rounded-lg object-cover"
                  />
                  <div className="min-w-0">
                    <p className="truncate font-medium">
                      {selectedVideo.title}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {selectedVideo.creator} ·{" "}
                      {formatBytes(selectedVideo.sizeBytes)}
                    </p>
                    <Badge className="mt-2" variant="secondary">
                      {videoSource === "device"
                        ? "Device storage upload"
                        : selectedFilePath
                          ? "Backend-stored"
                          : "Device-only upload"}
                    </Badge>
                  </div>
                </div>
              )}

              {selectedVideo && isUploadingDeviceSource && !uploadIsAllowed && (
                <p className="text-sm text-destructive">
                  Device-only uploads are limited to {MAX_MEDIA_UPLOAD_LABEL}.
                </p>
              )}

              <div className="flex flex-wrap gap-3">
                <Button
                  type="button"
                  className="gap-2"
                  onClick={() => void prepareStream()}
                  disabled={
                    uploading ||
                    isProcessing ||
                    isPaused ||
                    (selectedJob?.status === "completed" &&
                      !streamUnavailable) ||
                    !selectedVideo ||
                    (isUploadingDeviceSource && !uploadIsAllowed)
                  }
                >
                  {uploading || isProcessing ? (
                    <LoaderCircle className="animate-spin" />
                  ) : (
                    <Radio />
                  )}
                  {uploading
                    ? isUploadingDeviceSource
                      ? "Uploading video…"
                      : "Queueing stream…"
                    : isProcessing
                      ? "Preparing stream…"
                      : streamUnavailable
                        ? "Prepare again"
                        : "Prepare HLS stream"}
                </Button>
                {selectedJob?.status === "completed" && (
                  <Button
                    type="button"
                    variant="outline"
                    className="gap-2"
                    onClick={() => void playStream()}
                  >
                    <Play />
                    Play stream
                  </Button>
                )}
                {selectedJob?.status === "paused" && (
                  <Button
                    type="button"
                    variant="outline"
                    className="gap-2"
                    onClick={() => void resumeStream()}
                  >
                    <MonitorPlay />
                    Resume preparation
                  </Button>
                )}
              </div>

              {uploading && isUploadingDeviceSource && (
                <div className="space-y-2">
                  <div
                    role="progressbar"
                    aria-label="Video upload progress"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={Math.round(uploadProgress * 100)}
                    className="h-2 overflow-hidden rounded-full bg-muted"
                  >
                    <div
                      className="h-full bg-primary transition-[width]"
                      style={{ width: `${Math.round(uploadProgress * 100)}%` }}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Uploading {Math.round(uploadProgress * 100)}%
                  </p>
                </div>
              )}

              {selectedJob && (
                <div className="rounded-xl border border-border bg-background/50 p-4">
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-sm font-medium">
                      {selectedJob.status === "completed"
                        ? "Adaptive stream ready"
                        : selectedJob.status === "failed"
                          ? "Stream preparation failed"
                          : selectedJob.status === "paused"
                            ? "Preparation paused"
                            : "Preparing adaptive renditions"}
                    </span>
                    <Badge
                      variant={
                        selectedJob.status === "failed"
                          ? "destructive"
                          : "secondary"
                      }
                    >
                      {STATUS_LABEL[selectedJob.status]}
                    </Badge>
                  </div>
                  {(isProcessing || selectedJob.status === "completed") && (
                    <div
                      role="progressbar"
                      aria-label="HLS preparation progress"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(selectedJob.progress * 100)}
                      className="mt-3 h-2 overflow-hidden rounded-full bg-muted"
                    >
                      <div
                        className="h-full bg-primary transition-[width]"
                        style={{
                          width: `${Math.round(selectedJob.progress * 100)}%`,
                        }}
                      />
                    </div>
                  )}
                  {selectedJob.error && (
                    <p className="mt-3 text-sm text-destructive">
                      {selectedJob.error}
                    </p>
                  )}
                </div>
              )}
            </>
          )}

          {error && (
            <p
              role="alert"
              className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {error}
            </p>
          )}
          {activeJob?.status === "completed" && (
            <p className="text-xs text-muted-foreground">
              HLS playback uses a private one-hour ticket. Reopen the stream
              from this page if the ticket expires.
            </p>
          )}
        </div>
      </Panel>

      {playbackSource && (
        <MediaPlayerDialog
          source={playbackSource}
          onClose={() => setPlaybackSource(null)}
        />
      )}
    </PageContainer>
  );
}
