import { useMemo, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  CheckCircle2,
  CircleAlert,
  Film,
  LoaderCircle,
  Upload,
} from "lucide-react";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { PageContainer, Panel, PanelHeader } from "@/components/layout.tsx";
import { useDownloads } from "@/hooks/use-downloads.ts";
import { errorMessage } from "@/services/errors.ts";
import { getServices, type DownloadJob } from "@/services/index.ts";
import { formatBytes, STATUS_LABEL } from "@/lib/format.ts";
import {
  MAX_MEDIA_UPLOAD_BYTES,
  MAX_MEDIA_UPLOAD_LABEL,
} from "@/lib/media-upload.ts";
import {
  NATIVE_DOCUMENTS_MODE,
  requestNativeDownloadAccess,
} from "@/services/device-storage.ts";

export const Route = createFileRoute("/_app/converter")({
  head: () => ({ meta: [{ title: "Video Converter · MediaDock" }] }),
  component: VideoConverterPage,
});

const RESOLUTIONS = [1080, 720, 480, 360] as const;

function isTranscodeJob(job: DownloadJob) {
  return job.request.selection.operation === "video-transcode";
}

function VideoConverterPage() {
  const { jobs, refresh } = useDownloads();
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [targetHeight, setTargetHeight] =
    useState<(typeof RESOLUTIONS)[number]>(720);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [submittedJob, setSubmittedJob] = useState<DownloadJob | null>(null);
  const [error, setError] = useState<string | null>(null);

  const converterJobs = useMemo(
    () =>
      jobs
        .filter(isTranscodeJob)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        .slice(0, 6),
    [jobs],
  );
  const activeJob =
    converterJobs.find((job) => job.id === activeJobId) ??
    (submittedJob?.id === activeJobId ? submittedJob : null);

  const selectFile = (selected: File | null) => {
    setError(null);
    if (selected && selected.size > MAX_MEDIA_UPLOAD_BYTES) {
      setFile(null);
      setError(`Choose a video no larger than ${MAX_MEDIA_UPLOAD_LABEL}.`);
      return;
    }
    setFile(selected);
  };

  const startConversion = async () => {
    if (!file || uploading) return;
    if (file.size <= 0) {
      setError("Choose a non-empty video file.");
      return;
    }

    setUploading(true);
    setUploadProgress(0);
    setError(null);
    try {
      const services = getServices();
      const reachable = await services.connectivity.checkBackend();
      if (!reachable) {
        throw new Error(
          "The backend is unavailable. Check your connection and try again.",
        );
      }

      let folderName = await services.fileSystem.getFolderName();
      if (!folderName) {
        folderName = await services.fileSystem.chooseFolder();
      }
      if (!folderName) {
        throw new Error(
          "Choose a download folder in Settings before converting videos.",
        );
      }
      if (folderName === NATIVE_DOCUMENTS_MODE) {
        await requestNativeDownloadAccess();
      }

      const job = await services.videoTranscodes.upload(
        file,
        targetHeight,
        setUploadProgress,
      );
      setSubmittedJob(job);
      setActiveJobId(job.id);
      await refresh();
    } catch (reason) {
      setError(
        errorMessage(reason, "Could not upload the video for conversion."),
      );
    } finally {
      setUploading(false);
    }
  };

  return (
    <PageContainer className="mx-auto flex max-w-[1080px] flex-col gap-5">
      <div>
        <p className="text-sm text-muted-foreground">
          Convert videos on the MediaDock server
        </p>
        <h2 className="font-display text-2xl font-semibold tracking-tight">
          Video Converter
        </h2>
      </div>

      <Panel>
        <PanelHeader
          title="Create an MP4"
          description="Choose a video and output resolution. MediaDock converts it in the background and saves the result to your device."
        />
        <div className="space-y-5 px-5 pb-5">
          <div className="rounded-2xl border border-dashed border-border bg-background/50 p-5">
            <input
              ref={fileInput}
              type="file"
              accept="video/*,.3gp,.avi,.m4v,.mkv,.mov,.mp4,.mpeg,.mpg,.ts,.webm"
              className="sr-only"
              onChange={(event) => {
                selectFile(event.currentTarget.files?.[0] ?? null);
                event.currentTarget.value = "";
              }}
            />
            <div className="flex flex-col items-start gap-4 sm:flex-row sm:items-center sm:justify-between">
              <div className="flex min-w-0 items-center gap-3">
                <span className="grid size-11 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                  <Film className="size-5" />
                </span>
                <div className="min-w-0">
                  <p className="truncate font-medium">
                    {file?.name ?? "Select a video to convert"}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {file
                      ? formatBytes(file.size)
                      : "MP4, MOV, MKV, WebM and other common video files"}
                  </p>
                </div>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => fileInput.current?.click()}
                disabled={uploading}
              >
                <Upload className="mr-2 size-4" />
                Browse videos
              </Button>
            </div>
          </div>

          <div className="grid gap-4 sm:grid-cols-[1fr_auto] sm:items-end">
            <label className="block space-y-2 text-sm font-medium">
              Output resolution
              <select
                value={targetHeight}
                onChange={(event) =>
                  setTargetHeight(
                    Number(
                      event.currentTarget.value,
                    ) as (typeof RESOLUTIONS)[number],
                  )
                }
                disabled={uploading}
                className="h-11 w-full rounded-xl border border-border bg-background px-3 text-sm focus:border-primary"
              >
                {RESOLUTIONS.map((resolution) => (
                  <option key={resolution} value={resolution}>
                    {resolution}p
                  </option>
                ))}
              </select>
            </label>
            <Button
              type="button"
              onClick={() => void startConversion()}
              disabled={!file || uploading}
              className="h-11"
            >
              {uploading ? (
                <LoaderCircle className="mr-2 size-4 animate-spin" />
              ) : (
                <Film className="mr-2 size-4" />
              )}
              {uploading ? "Uploading video…" : "Convert video"}
            </Button>
          </div>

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
            Maximum upload: {MAX_MEDIA_UPLOAD_LABEL}. Large uploads also depend
            on available backend storage and hosting request limits. Converted
            videos use MP4 with H.264 video and AAC audio; smaller source videos
            are not upscaled.
          </p>
        </div>
      </Panel>

      {activeJob && (
        <Panel>
          <PanelHeader title="Current conversion" />
          <div className="space-y-3 px-5 pb-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium">
                  {activeJob.request.title} · {activeJob.qualityLabel}
                </p>
                <p className="text-sm text-muted-foreground">
                  {activeJob.status === "completed"
                    ? "The converted video is ready and will be saved to your device."
                    : STATUS_LABEL[activeJob.status]}
                </p>
              </div>
              <Badge variant="outline">{STATUS_LABEL[activeJob.status]}</Badge>
            </div>
            {activeJob.status === "completed" ? (
              <div className="flex items-center gap-2 text-sm text-emerald-600">
                <CheckCircle2 className="size-4" />
                Conversion complete
              </div>
            ) : activeJob.status === "failed" ? (
              <p className="text-sm text-destructive">
                {activeJob.error ?? "The video conversion failed."}
              </p>
            ) : (
              <div
                className="h-2 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label="Video conversion progress"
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
          title="Recent conversions"
          description="Jobs continue in the background while you use MediaDock."
        />
        <div className="divide-y divide-border/70 px-5">
          {converterJobs.length === 0 ? (
            <p className="py-5 text-sm text-muted-foreground">
              Your video conversions will appear here.
            </p>
          ) : (
            converterJobs.map((job) => (
              <button
                key={job.id}
                type="button"
                onClick={() => setActiveJobId(job.id)}
                className="flex w-full items-center justify-between gap-4 py-4 text-left"
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">
                    {job.request.title} · {job.qualityLabel}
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
