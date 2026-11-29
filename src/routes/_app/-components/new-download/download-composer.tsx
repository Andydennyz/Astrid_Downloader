import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { motion } from "motion/react";
import { ArrowRight, CheckCircle2, CirclePlay, Music2, Plus } from "lucide-react";
import { toast } from "sonner";
import { Panel } from "@/components/layout.tsx";
import MediaPlayerDialog from "@/components/media-player-dialog.tsx";
import MediaThumb from "@/components/media-thumb.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Spinner } from "@/components/ui/spinner.tsx";
import { useDownloads } from "@/hooks/use-downloads.ts";
import { errorMessage } from "@/services/errors.ts";
import { renderFilenameTemplate } from "@/services/filename.ts";
import { resolveSelection } from "@/services/format-selection.ts";
import { prepareRemoteMediaSource } from "@/lib/media-player.ts";
import { getServices } from "@/services/index.ts";
import type { AppSettings, DownloadJob, FormatSelection, MediaInfo, MediaPlaybackSource } from "@/services/index.ts";
import { initialSelection, outputFolder } from "../../-lib/new-download.ts";
import FormatOptions from "./format-options.tsx";
import MediaPreview from "./media-preview.tsx";
import SaveOptions from "./save-options.tsx";

// Re-enable after the production backend exposes the media preview endpoint.
const SHOW_ON_DEMAND_PREVIEW = false;

/** Everything after a successful analysis: preview, options, start. */
export default function DownloadComposer({
  info,
  settings,
  onDone,
}: {
  info: MediaInfo;
  settings: AppSettings;
  onDone: () => void;
}) {
  const { start } = useDownloads();
  const [selection, setSelection] = useState<FormatSelection>(() => initialSelection(info, settings));
  const [filename, setFilename] = useState("");
  const [starting, setStarting] = useState(false);
  const [started, setStarted] = useState<DownloadJob | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [playbackSource, setPlaybackSource] = useState<MediaPlaybackSource | null>(null);

  const resolved = resolveSelection(selection, info.formats, info.durationSec);
  const defaultFilename = renderFilenameTemplate(settings.advanced.filenameTemplate, {
    title: info.title,
    creator: info.creator,
    quality: resolved.qualityLabel,
    platform: info.platform,
  });
  const finalFolder = outputFolder(".", resolved.kind, info.creator, settings.general);
  const previewKind = resolved.kind;
  const customFormat = selection.customFormatId
    ? info.formats.find((format) => format.formatId === selection.customFormatId)
    : undefined;

  const handlePreview = async () => {
    setPreviewing(true);
    try {
      const source =
        info.platform === "other"
          ? {
              ...prepareRemoteMediaSource(info.sourceUrl),
              title: info.title,
            }
          : await getServices().media.getPlaybackSource(info.id, previewKind);
      setPlaybackSource({
        ...source,
        playbackId: info.id,
        sourceUrl: info.sourceUrl,
        creator: info.creator,
        thumbnailUrl: info.thumbnailUrl,
        mediaInfo: info,
      });
    } catch (error) {
      toast.error(errorMessage(error, "Could not start the media preview."));
    } finally {
      setPreviewing(false);
    }
  };

  const handleStart = async () => {
    setStarting(true);
    const job = await start({
      mediaId: info.id,
      sourceUrl: info.sourceUrl,
      title: info.title,
      creator: info.creator,
      thumbnailUrl: info.thumbnailUrl,
      durationSec: info.durationSec,
      selection: customFormat
        ? {
            ...selection,
            mode:
              customFormat.kind === "audio"
                ? "audio"
                : customFormat.kind === "video"
                  ? "video"
                  : "video+audio",
            container: customFormat.container === "webm" ? "webm" : "mp4",
          }
        : selection,
      filename: filename.trim() || defaultFilename,
      destination: finalFolder,
    });
    setStarting(false);
    if (job) {
      setStarted(job);
      toast.success("Added to queue", { description: info.title });
    }
  };

  if (started) {
    return (
      <motion.div initial={{ opacity: 0, scale: 0.98 }} animate={{ opacity: 1, scale: 1 }} transition={{ duration: 0.3, ease: "easeOut" }}>
        <Panel className="flex flex-col items-center gap-5 px-6 py-10 text-center">
          <div className="relative">
            <MediaThumb src={info.thumbnailUrl} alt="" kind={started.kind} className="w-56 rounded-xl" />
            <span className="absolute -right-3 -bottom-3 grid size-10 place-items-center rounded-full bg-emerald-500 text-white ring-4 ring-background">
              <CheckCircle2 className="size-5" />
            </span>
          </div>
          <div className="max-w-md">
            <h2 className="font-display text-xl font-semibold tracking-tight">Added to your queue</h2>
            <p className="pt-1 text-sm text-muted-foreground text-balance">
              <span className="text-foreground">{info.title}</span> will be saved as {started.qualityLabel} {started.extension.toUpperCase()}.
            </p>
          </div>
          <div className="flex flex-wrap justify-center gap-2">
            <Button nativeButton={false} render={<Link to="/queue" />} className="gap-2">
              View queue
              <ArrowRight />
            </Button>
            <Button variant="secondary" className="gap-2" onClick={() => setStarted(null)}>
              Different format
            </Button>
            <Button variant="ghost" className="gap-2" onClick={onDone}>
              <Plus />
              New link
            </Button>
          </div>
        </Panel>
      </motion.div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <MediaPreview info={info} />
      {SHOW_ON_DEMAND_PREVIEW && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
          <Button
            type="button"
            variant="outline"
            className="gap-2"
            disabled={previewing}
            onClick={() => void handlePreview()}
          >
            {previewing ? (
              <Spinner />
            ) : previewKind === "audio" ? (
              <Music2 />
            ) : (
              <CirclePlay />
            )}
            {previewing
              ? "Preparing preview…"
              : previewKind === "audio"
                ? "Listen without downloading"
                : "Watch without downloading"}
          </Button>
          <p className="text-xs text-muted-foreground">
            Streamed from the source; it is not saved to your device.
          </p>
        </div>
      )}
      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1fr)_400px]">
        <div className="min-w-0">
          <FormatOptions info={info} selection={selection} onChange={setSelection} />
        </div>
        <div className="xl:sticky xl:top-4">
          <SaveOptions
            resolved={resolved}
            filename={filename}
            defaultFilename={defaultFilename}
            onFilenameChange={setFilename}
            finalFolder="Selected folder or browser downloads"
            general={settings.general}
            starting={starting}
            onStart={() => void handleStart()}
          />
        </div>
      </div>
      {playbackSource && (
        <MediaPlayerDialog
          source={playbackSource}
          onClose={() => setPlaybackSource(null)}
        />
      )}
    </div>
  );
}
