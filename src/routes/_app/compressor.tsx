import { useMemo, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  CheckCircle2,
  CircleAlert,
  LoaderCircle,
  Minimize2,
  Upload,
} from "lucide-react";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { PageContainer, Panel, PanelHeader } from "@/components/layout.tsx";
import { useDownloads } from "@/hooks/use-downloads.ts";
import { formatBytes, STATUS_LABEL } from "@/lib/format.ts";
import {
  MAX_MEDIA_UPLOAD_BYTES,
  MAX_MEDIA_UPLOAD_LABEL,
} from "@/lib/media-upload.ts";
import { errorMessage } from "@/services/errors.ts";
import { getServices, type DownloadJob } from "@/services/index.ts";
import {
  NATIVE_DOCUMENTS_MODE,
  requestNativeDownloadAccess,
} from "@/services/device-storage.ts";

export const Route = createFileRoute("/_app/compressor")({
  head: () => ({ meta: [{ title: "Video Compressor · MediaDock" }] }),
  component: VideoCompressorPage,
});

function isCompressionJob(job: DownloadJob) {
  return job.request.selection.operation === "video-compression";
}

function VideoCompressorPage() {
  const { jobs, refresh } = useDownloads();
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [submittedJob, setSubmittedJob] = useState<DownloadJob | null>(null);
  const [error, setError] = useState<string | null>(null);

  const compressionJobs = useMemo(
    () =>
      jobs
        .filter(isCompressionJob)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        .slice(0, 6),
    [jobs],
  );
  const activeJob =
    compressionJobs.find((job) => job.id === activeJobId) ??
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

  const startCompression = async () => {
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
      if (!(await services.connectivity.checkBackend())) {
        throw new Error(
          "The backend is unavailable. Check your connection and try again.",
        );
      }

      let folderName = await services.fileSystem.getFolderName();
      if (!folderName) folderName = await services.fileSystem.chooseFolder();
      if (!folderName) {
        throw new Error(
          "Choose a download folder in Settings before compressing videos.",
        );
      }
      if (folderName === NATIVE_DOCUMENTS_MODE) {
        await requestNativeDownloadAccess();
      }

      const job = await services.videoCompressions.upload(
        file,
        setUploadProgress,
      );
      setSubmittedJob(job);
      setActiveJobId(job.id);
      await refresh();
    } catch (reason) {
      setError(
        errorMessage(reason, "Could not upload the video for compression."),
      );
    } finally {
      setUploading(false);
    }
  };

  return (
    <PageContainer className="mx-auto flex max-w-[1080px] flex-col gap-5">
      <div>
        <p className="text-sm text-muted-foreground">
          Compress videos on the MediaDock server
        </p>
        <h2 className="font-display text-2xl font-semibold tracking-tight">
          Video Compressor
        </h2>
      </div>

      <Panel>
        <PanelHeader
          title="Create a smaller MP4"
          description="Choose a video to encode with H.264 at CRF 28 and the medium preset. The source resolution is preserved."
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
                  <Minimize2 className="size-5" />
                </span>
                <div className="min-w-0">
                  <p className="truncate font-medium">
                    {file?.name ?? "Select a video to compress"}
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

          <Button
            type="button"
            onClick={() => void startCompression()}
            disabled={!file || uploading}
            className="h-11 w-full sm:w-auto"
          >
            {uploading ? (
              <LoaderCircle className="mr-2 size-4 animate-spin" />
            ) : (
              <Minimize2 className="mr-2 size-4" />
            )}
            {uploading ? "Uploading video…" : "Compress video"}
          </Button>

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
            Maximum upload: {MAX_MEDIA_UPLOAD_LABEL}. Output uses H.264 video
            with AAC audio. CRF 28 favors smaller files; output size depends on
            the source and may not be smaller if it is already highly
            compressed. Large uploads also depend on backend storage and hosting
            request limits.
          </p>
        </div>
      </Panel>

      {activeJob && (
        <Panel>
          <PanelHeader title="Current compression" />
          <div className="space-y-3 px-5 pb-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium">
                  {activeJob.request.title} · {activeJob.qualityLabel}
                </p>
                <p className="text-sm text-muted-foreground">
                  {activeJob.status === "completed"
                    ? "The compressed video is ready and will be saved to your device."
                    : STATUS_LABEL[activeJob.status]}
                </p>
              </div>
              <Badge variant="outline">{STATUS_LABEL[activeJob.status]}</Badge>
            </div>
            {activeJob.status === "completed" ? (
              <div className="flex items-center gap-2 text-sm text-emerald-600">
                <CheckCircle2 className="size-4" />
                Compression complete
              </div>
            ) : activeJob.status === "failed" ? (
              <p className="text-sm text-destructive">
                {activeJob.error ?? "The video compression failed."}
              </p>
            ) : (
              <div
                className="h-2 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label="Video compression progress"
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
          title="Recent compressions"
          description="Jobs continue in the background while you use MediaDock."
        />
        <div className="divide-y divide-border/70 px-5">
          {compressionJobs.length === 0 ? (
            <p className="py-5 text-sm text-muted-foreground">
              Your video compressions will appear here.
            </p>
          ) : (
            compressionJobs.map((job) => (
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
