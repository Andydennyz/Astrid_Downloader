import { useMemo, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  AudioLines,
  CheckCircle2,
  CircleAlert,
  LoaderCircle,
  Upload,
} from "lucide-react";
import { PageContainer, Panel, PanelHeader } from "@/components/layout.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useDownloads } from "@/hooks/use-downloads.ts";
import { formatBytes, STATUS_LABEL } from "@/lib/format.ts";
import {
  MAX_MEDIA_UPLOAD_BYTES,
  MAX_MEDIA_UPLOAD_LABEL,
} from "@/lib/media-upload.ts";
import { errorMessage } from "@/services/errors.ts";
import { getServices, type DownloadJob } from "@/services/index.ts";
import type { AudioExtractionFormat } from "@/services/types.ts";
import {
  NATIVE_DOCUMENTS_MODE,
  requestNativeDownloadAccess,
} from "@/services/device-storage.ts";

export const Route = createFileRoute("/_app/audio-extractor")({
  head: () => ({ meta: [{ title: "Audio Extractor · MediaDock" }] }),
  component: AudioExtractorPage,
});

const AUDIO_FORMATS: Array<{
  value: AudioExtractionFormat;
  label: string;
  detail: string;
}> = [
  { value: "mp3", label: "MP3", detail: "High-quality MP3 audio" },
  { value: "aac", label: "AAC (M4A)", detail: "Efficient AAC audio" },
  { value: "wav", label: "WAV", detail: "Uncompressed PCM audio" },
  { value: "flac", label: "FLAC", detail: "Lossless audio" },
  { value: "ogg", label: "OGG Vorbis", detail: "Open-format compressed audio" },
];

function isAudioExtractionJob(job: DownloadJob) {
  return job.request.selection.operation === "audio-extraction";
}

function AudioExtractorPage() {
  const { jobs, refresh } = useDownloads();
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [outputFormat, setOutputFormat] =
    useState<AudioExtractionFormat>("mp3");
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [submittedJob, setSubmittedJob] = useState<DownloadJob | null>(null);
  const [error, setError] = useState<string | null>(null);

  const extractionJobs = useMemo(
    () =>
      jobs
        .filter(isAudioExtractionJob)
        .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        .slice(0, 6),
    [jobs],
  );
  const activeJob =
    extractionJobs.find((job) => job.id === activeJobId) ??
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

  const startExtraction = async () => {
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
          "Choose a download folder in Settings before extracting audio.",
        );
      }
      if (folderName === NATIVE_DOCUMENTS_MODE) {
        await requestNativeDownloadAccess();
      }

      const job = await services.audioExtractions.upload(
        file,
        outputFormat,
        setUploadProgress,
      );
      setSubmittedJob(job);
      setActiveJobId(job.id);
      await refresh();
    } catch (reason) {
      setError(
        errorMessage(
          reason,
          "Could not upload the video for audio extraction.",
        ),
      );
    } finally {
      setUploading(false);
    }
  };

  return (
    <PageContainer className="mx-auto flex max-w-[1080px] flex-col gap-5">
      <div>
        <p className="text-sm text-muted-foreground">
          Extract audio on the MediaDock server
        </p>
        <h2 className="font-display text-2xl font-semibold tracking-tight">
          Audio Extractor
        </h2>
      </div>

      <Panel>
        <PanelHeader
          title="Create an audio file"
          description="Choose a video and audio format. MediaDock processes it in the background and saves the result to your device."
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
                  <AudioLines className="size-5" />
                </span>
                <div className="min-w-0">
                  <p className="truncate font-medium">
                    {file?.name ?? "Select a video to extract audio"}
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
              Output audio format
              <select
                value={outputFormat}
                onChange={(event) =>
                  setOutputFormat(
                    event.currentTarget.value as AudioExtractionFormat,
                  )
                }
                disabled={uploading}
                className="h-11 w-full rounded-xl border border-border bg-background px-3 text-sm focus:border-primary"
              >
                {AUDIO_FORMATS.map((format) => (
                  <option key={format.value} value={format.value}>
                    {format.label} — {format.detail}
                  </option>
                ))}
              </select>
            </label>
            <Button
              type="button"
              onClick={() => void startExtraction()}
              disabled={!file || uploading}
              className="h-11"
            >
              {uploading ? (
                <LoaderCircle className="mr-2 size-4 animate-spin" />
              ) : (
                <AudioLines className="mr-2 size-4" />
              )}
              {uploading ? "Uploading video…" : "Extract audio"}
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
            Maximum upload: {MAX_MEDIA_UPLOAD_LABEL}. Only the audio stream is
            encoded; the video stream is not re-encoded. AAC is saved in an M4A
            container. Large uploads also depend on available backend storage
            and hosting request limits.
          </p>
        </div>
      </Panel>

      {activeJob && (
        <Panel>
          <PanelHeader title="Current extraction" />
          <div className="space-y-3 px-5 pb-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="truncate font-medium">
                  {activeJob.request.title} · {activeJob.qualityLabel}
                </p>
                <p className="text-sm text-muted-foreground">
                  {activeJob.status === "completed"
                    ? "The extracted audio is ready and will be saved to your device."
                    : STATUS_LABEL[activeJob.status]}
                </p>
              </div>
              <Badge variant="outline">{STATUS_LABEL[activeJob.status]}</Badge>
            </div>
            {activeJob.status === "completed" ? (
              <div className="flex items-center gap-2 text-sm text-emerald-600">
                <CheckCircle2 className="size-4" />
                Extraction complete
              </div>
            ) : activeJob.status === "failed" ? (
              <p className="text-sm text-destructive">
                {activeJob.error ?? "The audio extraction failed."}
              </p>
            ) : (
              <div
                className="h-2 overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-label="Audio extraction progress"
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
          title="Recent extractions"
          description="Jobs continue in the background while you use MediaDock."
        />
        <div className="divide-y divide-border px-5">
          {extractionJobs.length === 0 ? (
            <p className="py-5 text-sm text-muted-foreground">
              Your audio extractions will appear here.
            </p>
          ) : (
            extractionJobs.map((job) => (
              <button
                key={job.id}
                type="button"
                className="flex w-full items-center justify-between gap-3 py-3 text-left"
                onClick={() => setActiveJobId(job.id)}
              >
                <span className="min-w-0">
                  <span className="block truncate text-sm font-medium">
                    {job.request.title} · {job.qualityLabel}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {STATUS_LABEL[job.status]}
                  </span>
                </span>
                <span className="text-xs text-muted-foreground">
                  {job.status === "completed"
                    ? "Ready"
                    : `${Math.round(job.progress * 100)}%`}
                </span>
              </button>
            ))
          )}
        </div>
      </Panel>
    </PageContainer>
  );
}
