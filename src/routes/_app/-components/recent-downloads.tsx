import { useState } from "react";
import { Link } from "@tanstack/react-router";
import { format } from "date-fns";
import {
  ArrowRight,
  Copy,
  MoreHorizontal,
  Play,
  RotateCcw,
  Trash2,
  Inbox,
} from "lucide-react";
import { toast } from "sonner";
import { Panel, PanelHeader } from "@/components/layout.tsx";
import MediaPlayerDialog from "@/components/media-player-dialog.tsx";
import MediaThumb from "@/components/media-thumb.tsx";
import StatusBadge from "@/components/status-badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.tsx";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip.tsx";
import { useDownloads } from "@/hooks/use-downloads.ts";
import {
  useFileActions,
  useRemoveHistoryEntry,
} from "@/hooks/use-media-data.ts";
import { formatBytes, formatDuration } from "@/lib/format.ts";
import { errorMessage } from "@/services/errors.ts";
import {
  getServices,
  type HistoryEntry,
  type MediaPlaybackSource,
} from "@/services/index.ts";
import { outputFolder } from "../-lib/new-download.ts";

function QuickActions({ entry }: { entry: HistoryEntry }) {
  const [playbackSource, setPlaybackSource] =
    useState<MediaPlaybackSource | null>(null);
  const files = useFileActions();
  const { start } = useDownloads();
  const removeEntry = useRemoveHistoryEntry();
  const { settings } = getServices();

  const redownload = async () => {
    const prefs = await settings.get();
    const job = await start({
      sourceUrl: entry.sourceUrl,
      title: entry.title,
      creator: entry.creator,
      thumbnailUrl: entry.thumbnailUrl,
      durationSec: entry.durationSec,
      selection: {
        mode: entry.kind === "audio" ? "audio" : "video+audio",
        videoQuality: prefs.general.defaultVideoQuality,
        audioFormat: prefs.general.defaultAudioFormat,
        container: prefs.general.defaultContainer,
      },
      destination: outputFolder(".", entry.kind, entry.creator, prefs.general),
    });
    if (job) toast.success("Added to queue", { description: entry.title });
  };

  const copyOriginalLink = async () => {
    try {
      await getServices().clipboard.writeText(entry.sourceUrl);
      toast.success("Original link copied");
    } catch (error) {
      toast.error(errorMessage(error, "Could not copy the original link."));
    }
  };

  const hasFile =
    Boolean(entry.libraryId && entry.filename) || Boolean(entry.filePath);
  const filename =
    entry.filename ??
    entry.filePath?.replace(/\\/g, "/").split("/").pop() ??
    "";
  return (
    <>
      <div className="flex items-center justify-end gap-0.5">
        {hasFile ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Open file"
                  onClick={async () => {
                    const playbackId = entry.libraryId ?? entry.id;
                    const source = await files.open(
                      playbackId,
                      filename,
                      entry.filePath,
                      { kind: entry.kind, sourceUrl: entry.sourceUrl },
                    );
                    if (source) {
                      setPlaybackSource({
                        ...source,
                        playbackId,
                        sourceUrl: entry.sourceUrl,
                        creator: entry.creator,
                        thumbnailUrl: entry.thumbnailUrl,
                      });
                    }
                  }}
                />
              }
            >
              <Play />
            </TooltipTrigger>
            <TooltipContent>Open file</TooltipContent>
          </Tooltip>
        ) : (
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Retry download"
                  onClick={() => void redownload()}
                />
              }
            >
              <RotateCcw />
            </TooltipTrigger>
            <TooltipContent>Retry download</TooltipContent>
          </Tooltip>
        )}
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="More actions"
              />
            }
          >
            <MoreHorizontal />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-48">
            {hasFile && (
              <>
                <DropdownMenuItem onClick={() => void files.copyPath(filename)}>
                  <Copy />
                  Copy filename
                </DropdownMenuItem>
              </>
            )}
            <DropdownMenuItem onClick={() => void redownload()}>
              <RotateCcw />
              Download again
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => void copyOriginalLink()}>
              <Copy />
              Copy original link
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              variant="destructive"
              onClick={() => void removeEntry(entry)}
            >
              <Trash2 />
              Delete history and media
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {playbackSource && (
        <MediaPlayerDialog
          source={playbackSource}
          onClose={() => setPlaybackSource(null)}
        />
      )}
    </>
  );
}

const HEAD = ["Media", "Format", "Quality", "Size", "Date", "Status", ""];

export default function RecentDownloads({
  entries,
}: {
  entries: HistoryEntry[] | undefined;
}) {
  return (
    <Panel className="min-w-0">
      <PanelHeader
        title="Recent downloads"
        description="Your latest finished, failed and cancelled downloads"
        action={
          <Button
            variant="ghost"
            size="sm"
            nativeButton={false}
            render={<Link to="/history" />}
          >
            View history
            <ArrowRight />
          </Button>
        }
      />
      {!entries ? (
        <div className="flex flex-col gap-2 px-5 pb-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-14 w-full rounded-xl" />
          ))}
        </div>
      ) : entries.length === 0 ? (
        <Empty className="pb-10">
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <Inbox />
            </EmptyMedia>
            <EmptyTitle>No downloads yet</EmptyTitle>
            <EmptyDescription>
              Paste a link to start your first download.
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            <Button size="sm" nativeButton={false} render={<Link to="/new" />}>
              New download
            </Button>
          </EmptyContent>
        </Empty>
      ) : (
        <>
          <div className="space-y-3 px-4 pb-4 xl:hidden">
            {entries.map((entry) => (
              <div
                key={entry.id}
                className="flex min-w-0 items-start gap-3 rounded-xl border border-border/70 bg-background/50 p-3"
              >
                <MediaThumb
                  src={entry.thumbnailUrl}
                  alt=""
                  kind={entry.kind}
                  className="h-12 w-16 shrink-0 rounded-md"
                />
                <div className="min-w-0 flex-1">
                  <div className="truncate text-sm font-medium">
                    {entry.title}
                  </div>
                  <div className="truncate text-xs text-muted-foreground">
                    {entry.creator} · {formatDuration(entry.durationSec)}
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
                    <span>{entry.extension.toUpperCase()}</span>
                    <span>{entry.qualityLabel}</span>
                    <span>{formatBytes(entry.sizeBytes)}</span>
                    <span>
                      {format(new Date(entry.timestamp), "MMM d, HH:mm")}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <StatusBadge status={entry.status} />
                    </div>
                    <QuickActions entry={entry} />
                  </div>
                </div>
              </div>
            ))}
          </div>
          <div className="hidden overflow-x-auto pb-2 xl:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-y bg-muted/30 text-left text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
                  {HEAD.map((h, i) => (
                    <th
                      key={i}
                      className="px-3 py-2.5 font-semibold first:pl-5"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => (
                  <tr
                    key={entry.id}
                    className="border-b border-border/60 transition-colors last:border-0 hover:bg-muted/30"
                  >
                    <td className="px-3 py-2.5">
                      <div className="flex min-w-0 items-center gap-3">
                        <div className="grid h-10 w-[72px] shrink-0 place-items-center">
                          <MediaThumb
                            src={entry.thumbnailUrl}
                            alt=""
                            kind={entry.kind}
                            className={
                              entry.kind === "audio"
                                ? "h-10 rounded-md"
                                : "w-[72px] rounded-md"
                            }
                          />
                        </div>
                        <div className="min-w-0">
                          <div className="max-w-[320px] truncate font-medium">
                            {entry.title}
                          </div>
                          <div className="truncate text-xs text-muted-foreground">
                            {entry.creator} ·{" "}
                            {formatDuration(entry.durationSec)}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium">
                        {entry.extension.toUpperCase()}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground">
                      {entry.qualityLabel}
                    </td>
                    <td className="px-3 py-2.5 text-muted-foreground tabular-nums">
                      {formatBytes(entry.sizeBytes)}
                    </td>
                    <td className="px-3 py-2.5 whitespace-nowrap text-muted-foreground">
                      {format(new Date(entry.timestamp), "MMM d, HH:mm")}
                    </td>
                    <td className="px-3 py-2.5">
                      <StatusBadge status={entry.status} />
                    </td>
                    <td className="px-3 py-2.5">
                      <QuickActions entry={entry} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Panel>
  );
}
