import { useMemo, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Capacitor } from "@capacitor/core";
import { CheckCircle2, CircleAlert, Image, LoaderCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { PageContainer, Panel, PanelHeader } from "@/components/layout.tsx";
import { useDownloads } from "@/hooks/use-downloads.ts";
import { formatBytes, formatDuration, STATUS_LABEL } from "@/lib/format.ts";
import {
  MAX_MEDIA_UPLOAD_BYTES,
  MAX_MEDIA_UPLOAD_LABEL,
} from "@/lib/media-upload.ts";
import { useLibrary } from "@/hooks/use-media-data.ts";
import { errorMessage } from "@/services/errors.ts";
import { getServices, type DownloadJob } from "@/services/index.ts";
import {
  listDeviceMedia,
  requestDeviceMediaAccess,
  type DeviceMediaItem,
} from "@/services/device-media.ts";
import {
  NATIVE_DOCUMENTS_MODE,
  requestNativeDownloadAccess,
} from "@/services/device-storage.ts";

export const Route = createFileRoute("/_app/gif-maker")({
  head: () => ({ meta: [{ title: "GIF Maker · MediaDock" }] }),
  component: GifMakerPage,
});

function isGifJob(job: DownloadJob) {
  return job.request.selection.operation === "gif-conversion";
}

function GifMakerPage() {
  const { jobs, refresh } = useDownloads();
  const libraryQuery = useLibrary({ kind: "video" });
  const [videoSource, setVideoSource] = useState<"library" | "device">(
    "library",
  );
  const [deviceVideos, setDeviceVideos] = useState<DeviceMediaItem[]>([]);
  const [deviceOffset, setDeviceOffset] = useState(0);
  const [deviceHasMore, setDeviceHasMore] = useState(false);
  const [deviceLoading, setDeviceLoading] = useState(false);
  const [deviceError, setDeviceError] = useState<unknown>(null);
  const [selectedItemId, setSelectedItemId] = useState("");
  const [startTime, setStartTime] = useState("0");
  const [clipDuration, setClipDuration] = useState("4");
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [submittedJob, setSubmittedJob] = useState<DownloadJob | null>(null);
  const [error, setError] = useState<string | null>(null);

  const isAndroid = Capacitor.getPlatform() === "android";
  const videos =
    videoSource === "device" ? deviceVideos : (libraryQuery.data ?? []);
  const selectedItem =
    videos.find((item) => item.id === selectedItemId) ?? videos[0];
  const sourceError =
    videoSource === "device" ? deviceError : libraryQuery.error;
  const sourceLoading =
    videoSource === "device"
      ? deviceLoading && deviceVideos.length === 0
      : libraryQuery.isLoading;
  const gifJobs = useMemo(
    () =>
      jobs
        .filter(isGifJob)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        .slice(0, 6),
    [jobs],
  );
  const activeJob =
    gifJobs.find((job) => job.id === activeJobId) ??
    (submittedJob?.id === activeJobId ? submittedJob : null);
  const startTimeSec = Number(startTime);
  const clipDurationSec = Number(clipDuration);
  const segmentIsValid =
    Number.isFinite(startTimeSec) &&
    startTimeSec >= 0 &&
    Number.isFinite(clipDurationSec) &&
    clipDurationSec >= 0.5 &&
    clipDurationSec <= 10 &&
    (!selectedItem ||
      selectedItem.durationSec <= 0 ||
      startTimeSec + clipDurationSec <= selectedItem.durationSec);
  const uploadIsAllowed =
    !!selectedItem &&
    selectedItem.sizeBytes > 0 &&
    selectedItem.sizeBytes <= MAX_MEDIA_UPLOAD_BYTES &&
    (videoSource !== "device" ||
      Boolean(
        selectedItem && "nativeUri" in selectedItem && selectedItem.nativeUri,
      ));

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
      setDeviceError(reason);
    } finally {
      setDeviceLoading(false);
    }
  };

  const createGif = async () => {
    if (!selectedItem || uploading || !segmentIsValid || !uploadIsAllowed) {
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

      let folderName = await services.fileSystem.getFolderName();
      if (!folderName) folderName = await services.fileSystem.chooseFolder();
      if (!folderName) {
        throw new Error(
          "Choose a download folder in Settings before creating a GIF.",
        );
      }
      if (folderName === NATIVE_DOCUMENTS_MODE) {
        await requestNativeDownloadAccess();
      }

      let job: DownloadJob;
      if (videoSource === "device") {
        if (!("nativeUri" in selectedItem) || !selectedItem.nativeUri) {
          throw new Error("This device video is no longer available.");
        }
        job = await services.library.createGifFromDevice(
          {
            uri: selectedItem.nativeUri,
            filename: selectedItem.filename,
            durationSec: selectedItem.durationSec,
          },
          startTimeSec,
          clipDurationSec,
          setUploadProgress,
        );
      } else {
        job = await services.library.createGif(
          selectedItem,
          startTimeSec,
          clipDurationSec,
          setUploadProgress,
        );
      }
      setSubmittedJob(job);
      setActiveJobId(job.id);
      await refresh();
    } catch (reason) {
      setError(errorMessage(reason, "Could not create a GIF from this video."));
    } finally {
      setUploading(false);
    }
  };

  return (
    <PageContainer className="mx-auto flex max-w-[1080px] flex-col gap-5">
      <div>
        <p className="text-sm text-muted-foreground">
          Make a short animated GIF from a downloaded or device video
        </p>
        <h2 className="font-display text-2xl font-semibold tracking-tight">
          GIF Maker
        </h2>
      </div>

      <Panel>
        <PanelHeader
          title="Create an animated GIF"
          description="Choose a video from MediaDock or device storage, then select a segment. GIFs are limited to 12 fps and 480 px wide."
        />
        <div className="space-y-5 px-5 pb-5">
          <label className="block space-y-2 text-sm font-medium">
            Video source
            <select
              value={videoSource}
              onChange={(event) => {
                const nextSource = event.currentTarget.value as
                  "library" | "device";
                setVideoSource(nextSource);
                setSelectedItemId("");
                if (nextSource === "device" && deviceVideos.length === 0) {
                  void loadDeviceVideos();
                }
              }}
              disabled={uploading}
              className="h-11 w-full rounded-xl border border-border bg-background px-3 text-sm focus:border-primary"
            >
              <option value="library">MediaDock downloads</option>
              {isAndroid && <option value="device">Device storage</option>}
            </select>
          </label>

          {Boolean(sourceError) && (
            <div role="alert" className="text-sm text-destructive">
              {errorMessage(sourceError, "Could not load your videos.")}
            </div>
          )}

          {sourceLoading ? (
            <p className="py-4 text-center text-sm text-muted-foreground">
              Loading videos…
            </p>
          ) : videos.length === 0 ? (
            <p className="rounded-2xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
              {videoSource === "device"
                ? "No videos were found in device storage."
                : "Download a video first; it will appear here."}
            </p>
          ) : (
            <>
              <label className="block space-y-2 text-sm font-medium">
                Video
                <select
                  value={selectedItem?.id ?? ""}
                  onChange={(event) => {
                    setSelectedItemId(event.currentTarget.value);
                    setStartTime("0");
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

              {videoSource === "device" && deviceHasMore && (
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => void loadDeviceVideos(true)}
                  disabled={deviceLoading || uploading}
                >
                  {deviceLoading ? (
                    <LoaderCircle className="mr-2 size-4 animate-spin" />
                  ) : null}
                  Load more device videos
                </Button>
              )}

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
                  </div>
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block space-y-2 text-sm font-medium">
                  Start time (seconds)
                  <input
                    type="number"
                    min="0"
                    max={selectedItem?.durationSec || undefined}
                    step="0.1"
                    value={startTime}
                    onChange={(event) =>
                      setStartTime(event.currentTarget.value)
                    }
                    disabled={uploading}
                    className="h-11 w-full rounded-xl border border-border bg-background px-3 text-sm focus:border-primary"
                  />
                </label>
                <label className="block space-y-2 text-sm font-medium">
                  Clip duration (seconds, max 10)
                  <input
                    type="number"
                    min="0.5"
                    max="10"
                    step="0.5"
                    value={clipDuration}
                    onChange={(event) =>
                      setClipDuration(event.currentTarget.value)
                    }
                    disabled={uploading}
                    className="h-11 w-full rounded-xl border border-border bg-background px-3 text-sm focus:border-primary"
                  />
                </label>
              </div>

              {!segmentIsValid && (
                <p className="text-sm text-destructive">
                  Choose a valid segment within the video, between 0.5 and 10
                  seconds long.
                </p>
              )}
              {selectedItem &&
                selectedItem.sizeBytes > MAX_MEDIA_UPLOAD_BYTES && (
                  <p className="text-sm text-destructive">
                    This video exceeds the {MAX_MEDIA_UPLOAD_LABEL} upload
                    limit.
                  </p>
                )}

              <Button
                type="button"
                className="h-11"
                onClick={() => void createGif()}
                disabled={
                  !selectedItem ||
                  !segmentIsValid ||
                  !uploadIsAllowed ||
                  uploading
                }
              >
                {uploading ? (
                  <LoaderCircle className="mr-2 size-4 animate-spin" />
                ) : (
                  <Image className="mr-2 size-4" />
                )}
                {uploading ? "Uploading video…" : "Create GIF"}
              </Button>
            </>
          )}

          {uploading && (
            <div className="space-y-2" aria-live="polite">
              <div className="flex justify-between text-sm text-muted-foreground">
                <span>Uploading video</span>
                <span>{Math.round(uploadProgress * 100)}%</span>
              </div>
              <div
                className="h-2 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label="Video upload progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(uploadProgress * 100)}
              >
                <div
                  className="h-full rounded-full bg-primary transition-[width]"
                  style={{ width: `${Math.round(uploadProgress * 100)}%` }}
                />
              </div>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive"
            >
              <CircleAlert className="mt-0.5 size-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <p className="text-xs leading-relaxed text-muted-foreground">
            GIFs are limited to 10 seconds, 12 frames per second, and 480 px
            maximum width. The source video is uploaded for server-side
            processing (up to {MAX_MEDIA_UPLOAD_LABEL}); the temporary copy is
            removed after conversion.
          </p>
        </div>
      </Panel>

      {activeJob && (
        <Panel>
          <PanelHeader title="Current GIF" />
          <div className="space-y-3 px-5 pb-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium">
                  {activeJob.request.title}
                </p>
                <p className="text-sm text-muted-foreground">
                  {activeJob.status === "completed"
                    ? "The GIF is ready and will be saved to your device."
                    : STATUS_LABEL[activeJob.status]}
                </p>
              </div>
              <Badge variant="outline">{STATUS_LABEL[activeJob.status]}</Badge>
            </div>
            {activeJob.status === "completed" ? (
              <div className="flex items-center gap-2 text-sm text-emerald-600">
                <CheckCircle2 className="size-4" />
                GIF complete
              </div>
            ) : activeJob.status === "failed" ? (
              <p className="text-sm text-destructive">
                {activeJob.error ?? "GIF conversion failed."}
              </p>
            ) : (
              <div
                className="h-2 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label="GIF conversion progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(activeJob.progress * 100)}
              >
                <div
                  className="h-full rounded-full bg-primary transition-[width]"
                  style={{ width: `${Math.round(activeJob.progress * 100)}%` }}
                />
              </div>
            )}
          </div>
        </Panel>
      )}

      <Panel>
        <PanelHeader
          title="Recent GIFs"
          description="GIF processing continues in the background. Completed files save to your device."
        />
        <div className="divide-y divide-border/70 px-5">
          {gifJobs.length === 0 ? (
            <p className="py-5 text-sm text-muted-foreground">
              Your GIF jobs will appear here.
            </p>
          ) : (
            gifJobs.map((job) => (
              <button
                key={job.id}
                type="button"
                onClick={() => {
                  setSubmittedJob(null);
                  setActiveJobId(job.id);
                }}
                className="flex w-full items-center justify-between gap-4 py-4 text-left"
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">
                    {job.request.title}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {STATUS_LABEL[job.status]}
                    {job.status === "processing"
                      ? ` · ${Math.round(job.progress * 100)}%`
                      : ""}
                  </span>
                </span>
                <Badge variant="outline">{STATUS_LABEL[job.status]}</Badge>
              </button>
            ))
          )}
        </div>
      </Panel>
    </PageContainer>
  );
}
