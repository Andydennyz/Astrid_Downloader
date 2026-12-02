import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { LoaderCircle, MonitorPlay, Play, Radio } from "lucide-react";
import MediaPlayerDialog from "@/components/media-player-dialog.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { PageContainer, Panel, PanelHeader } from "@/components/layout.tsx";
import { useDownloads } from "@/hooks/use-downloads.ts";
import { useLibrary } from "@/hooks/use-media-data.ts";
import { formatBytes, formatDuration, STATUS_LABEL } from "@/lib/format.ts";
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
  const libraryQuery = useLibrary({ kind: "video" });
  const [selectedItemId, setSelectedItemId] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [submittedJob, setSubmittedJob] = useState<DownloadJob | null>(null);
  const [playbackSource, setPlaybackSource] =
    useState<MediaPlaybackSource | null>(null);
  const [streamUnavailable, setStreamUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const videos = libraryQuery.data ?? [];
  const selectedItem =
    videos.find((item) => item.id === selectedItemId) ?? videos[0];
  const hlsJobs = useMemo(
    () =>
      jobs
        .filter(isHlsJob)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt)),
    [jobs],
  );
  const selectedJob = selectedItem
    ? (hlsJobs.find(
        (job) => job.request.selection.sourceLibraryId === selectedItem.id,
      ) ??
      (submittedJob?.request.selection.sourceLibraryId === selectedItem.id
        ? submittedJob
        : undefined))
    : undefined;
  const activeJob =
    hlsJobs.find((job) => job.id === activeJobId) ??
    (submittedJob?.id === activeJobId ? submittedJob : null);
  const isProcessing =
    selectedJob?.status === "queued" ||
    selectedJob?.status === "downloading" ||
    selectedJob?.status === "processing";
  const isPaused = selectedJob?.status === "paused";
  const uploadIsAllowed =
    !!selectedItem &&
    selectedItem.sizeBytes > 0 &&
    selectedItem.sizeBytes <= MAX_MEDIA_UPLOAD_BYTES;
  const isUploadingDeviceSource = !!selectedItem && !selectedItem.filePath;

  const prepareStream = async () => {
    if (
      !selectedItem ||
      uploading ||
      isProcessing ||
      (selectedJob?.status === "completed" && !streamUnavailable) ||
      isPaused
    ) {
      return;
    }
    if (!selectedItem.filePath && !uploadIsAllowed) {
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

      if (!selectedItem.filePath) {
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

      const job = await services.library.prepareHls(
        selectedItem,
        setUploadProgress,
      );
      setStreamUnavailable(false);
      setSubmittedJob(job);
      setActiveJobId(job.id);
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason, "Could not prepare this HLS stream."));
    } finally {
      setUploading(false);
    }
  };

  const playStream = async () => {
    if (!selectedItem) return;
    setError(null);
    try {
      const source = await getServices().library.getHlsPlaybackSource(
        selectedItem.id,
      );
      setStreamUnavailable(false);
      setPlaybackSource({
        ...source,
        creator: selectedItem.creator,
        thumbnailUrl: selectedItem.thumbnailUrl,
        playbackId: selectedItem.id,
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
          {libraryQuery.isError ? (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(libraryQuery.error, "Could not load your videos.")}
            </p>
          ) : videos.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
              Download a video first; it will appear here.
            </p>
          ) : (
            <>
              <label className="block space-y-2 text-sm font-medium">
                Video
                <select
                  value={selectedItem?.id ?? ""}
                  onChange={(event) => {
                    setSelectedItemId(event.currentTarget.value);
                    setStreamUnavailable(false);
                    setError(null);
                  }}
                  disabled={uploading}
                  className="h-11 w-full rounded-xl border border-border bg-background px-3 text-sm focus:border-primary"
                >
                  {videos.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.title} · {formatDuration(item.durationSec)} ·{" "}
                      {formatBytes(item.sizeBytes)}
                    </option>
                  ))}
                </select>
              </label>

              {selectedItem && (
                <div className="flex items-center gap-3 rounded-xl border border-border bg-background/50 p-3">
                  <img
                    src={selectedItem.thumbnailUrl}
                    alt=""
                    className="aspect-video w-28 rounded-lg object-cover"
                  />
                  <div className="min-w-0">
                    <p className="truncate font-medium">{selectedItem.title}</p>
                    <p className="text-sm text-muted-foreground">
                      {selectedItem.creator} ·{" "}
                      {formatBytes(selectedItem.sizeBytes)}
                    </p>
                    <Badge className="mt-2" variant="secondary">
                      {selectedItem.filePath
                        ? "Backend-stored"
                        : "Device-only upload"}
                    </Badge>
                  </div>
                </div>
              )}

              {selectedItem && !selectedItem.filePath && !uploadIsAllowed && (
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
                    !selectedItem ||
                    (!selectedItem.filePath && !uploadIsAllowed)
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
