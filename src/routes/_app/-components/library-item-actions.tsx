import { useState, type ReactNode } from "react";
import { Download, Heart, Play, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import MediaPlayerDialog from "@/components/media-player-dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { useDownloads } from "@/hooks/use-downloads.ts";
import { useFileActions, useRemoveLibraryItem } from "@/hooks/use-media-data.ts";
import { errorMessage } from "@/services/errors.ts";
import { getServices, type LibraryItem } from "@/services/index.ts";
import type { MediaPlaybackSource } from "@/services/types.ts";
import { useAudioFavorites } from "@/hooks/use-audio-favorites.ts";
import { buildRedownloadRequest, getHttpSourceUrl } from "../-lib/new-download.ts";

export function MediaSourceLink({
  sourceUrl,
  title,
  className,
}: {
  sourceUrl: string;
  title: string;
  className?: string;
}) {
  const href = getHttpSourceUrl(sourceUrl);
  if (!href) return <span className={className}>{title}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
      {title}
    </a>
  );
}

export function LibraryItemPreviewTrigger({
  item,
  children,
  className,
  audioQueue,
  videoQueue,
}: {
  item: LibraryItem;
  children: ReactNode;
  className: string;
  audioQueue?: LibraryItem[];
  videoQueue?: LibraryItem[];
}) {
  const [previewSource, setPreviewSource] = useState<MediaPlaybackSource | null>(null);
  const { open } = useFileActions();

  const play = async () => {
    const source = await open(item.id, item.filename, item.filePath, {
      kind: item.kind,
      sourceUrl: item.sourceUrl,
    });
    if (source) {
      setPreviewSource({
        ...source,
        playbackId: item.id,
        sourceUrl: item.sourceUrl,
        creator: item.creator,
        thumbnailUrl: item.thumbnailUrl,
      });
    }
  };

  return (
    <>
      <button
        type="button"
        aria-label={`${item.kind === "audio" ? "Play" : "Watch"} ${item.title}`}
        className={className}
        onClick={() => void play()}
      >
        {children}
      </button>
      {previewSource && (
        <MediaPlayerDialog
          source={previewSource}
          audioQueue={audioQueue}
          videoQueue={videoQueue}
          onClose={() => setPreviewSource(null)}
        />
      )}
    </>
  );
}

export function AudioFavoriteButton({ item }: { item: LibraryItem }) {
  const { favorites, error, toggle } = useAudioFavorites();
  const isFavorite = favorites.includes(item.id);

  return (
    <div className="flex items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={
          isFavorite
            ? `Remove ${item.title} from favorites`
            : `Add ${item.title} to favorites`
        }
        aria-pressed={isFavorite}
        onClick={() => toggle(item.id)}
      >
        <Heart className={isFavorite ? "fill-current text-rose-500" : ""} />
      </Button>
      {error && (
        <span role="alert" className="sr-only">
          {error}
        </span>
      )}
    </div>
  );
}

export default function LibraryItemActions({
  item,
  layout,
  audioQueue,
  videoQueue,
}: {
  item: LibraryItem;
  layout: "grid" | "list";
  audioQueue?: LibraryItem[];
  videoQueue?: LibraryItem[];
}) {
  const [previewSource, setPreviewSource] = useState<MediaPlaybackSource | null>(null);
  const { open, download } = useFileActions();
  const { start } = useDownloads();
  const removeItem = useRemoveLibraryItem();
  const sourceUrl = getHttpSourceUrl(item.sourceUrl);
  const playLabel = item.kind === "audio" ? "Play preview" : "Watch";

  const downloadAgain = async () => {
    if (!sourceUrl) {
      toast.error("The original media link is unavailable, so this item cannot be downloaded again.");
      return;
    }

    try {
      const settings = await getServices().settings.get();
      const job = await start(buildRedownloadRequest(item, settings));
      if (job) toast.success("Added to queue", { description: item.title });
    } catch (error) {
      toast.error(errorMessage(error, "Could not download this media again."));
    }
  };

  return (
    <>
      <div
        className={
          layout === "grid"
            ? "grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2"
            : "flex flex-wrap gap-2"
        }
      >
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={layout === "grid" ? "min-w-0" : "min-w-0 flex-1"}
          onClick={async () => {
            const source = await open(item.id, item.filename, item.filePath, {
              kind: item.kind,
              sourceUrl: item.sourceUrl,
            });
            if (source) {
              setPreviewSource({
                ...source,
                playbackId: item.id,
                sourceUrl: item.sourceUrl,
                creator: item.creator,
                thumbnailUrl: item.thumbnailUrl,
              });
            }
          }}
        >
          <Play />
          {playLabel}
        </Button>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className={layout === "grid" ? "min-w-0" : "min-w-0 flex-1"}
          title="Download this saved media to your device"
          onClick={() =>
            void download(item.id, item.filename, item.filePath || undefined)
          }
        >
          <Download />
          Download
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          className={
            layout === "grid" ? "col-span-2 min-w-0" : "min-w-0 flex-1"
          }
          disabled={!sourceUrl}
          title={sourceUrl ? "Download this media again" : "Original source link is unavailable"}
          onClick={() => void downloadAgain()}
        >
          <RotateCcw />
          Download again
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`Delete ${item.title}`}
          onClick={() => void removeItem(item)}
        >
          <Trash2 className="size-3.5" />
        </Button>
      </div>
      {previewSource && (
        <MediaPlayerDialog
          source={previewSource}
          audioQueue={audioQueue}
          videoQueue={videoQueue}
          onClose={() => setPreviewSource(null)}
        />
      )}
    </>
  );
}
