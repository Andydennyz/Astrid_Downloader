import { useState, type FormEvent } from "react";
import {
  AudioLines,
  Info,
  ListPlus,
  MoreVertical,
  Plus,
  Share2,
  Trash2,
} from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.tsx";
import { Button } from "@/components/ui/button.tsx";
import { formatBytes, formatDuration, PLATFORM_LABEL } from "@/lib/format.ts";
import type { RemoteMediaSource } from "@/lib/media-player.ts";
import { getPlaybackPositionKey } from "@/services/playback-preferences.ts";
import { errorMessage } from "@/services/errors.ts";
import { toast } from "sonner";
import { shareMediaSource } from "@/services/device-media.ts";
import {
  getServices,
  type LocalMediaFileDetails,
  type MediaInfo,
} from "@/services/index.ts";
import {
  cacheMediaInfo,
  getCachedMediaInfo,
} from "@/services/media-info-cache.ts";
import {
  loadMediaPlaylists,
  saveMediaPlaylists,
  type SavedMediaPlaylist,
} from "@/services/media-playlist-storage.ts";

type PlayerSource = RemoteMediaSource & {
  title: string;
  localFileDetails?: LocalMediaFileDetails;
};
type PlaylistState = {
  playlists: SavedMediaPlaylist[];
  error: string | null;
};

function readPlaylistState(): PlaylistState {
  try {
    return { playlists: loadMediaPlaylists(), error: null };
  } catch (caughtError) {
    return {
      playlists: [],
      error: errorMessage(caughtError, "Could not load media playlists."),
    };
  }
}

function createId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export default function MediaPlayerActions({
  source,
  onPlayAsAudio,
}: {
  source: PlayerSource;
  onPlayAsAudio?: () => void;
}) {
  const [infoOpen, setInfoOpen] = useState(false);
  const [info, setInfo] = useState<MediaInfo | null>(source.mediaInfo ?? null);
  const [infoLoading, setInfoLoading] = useState(false);
  const [infoError, setInfoError] = useState<string | null>(null);
  const [showLocalDetails, setShowLocalDetails] = useState(false);
  const [playlistOpen, setPlaylistOpen] = useState(false);
  const [playlistTitle, setPlaylistTitle] = useState("");
  const [playlistState, setPlaylistState] =
    useState<PlaylistState>(readPlaylistState);
  const mediaId =
    source.playbackId ??
    source.mediaInfo?.id ??
    getPlaybackPositionKey({ url: source.sourceUrl ?? source.url });
  const uploadedAt =
    info?.uploadedAt && Number.isFinite(Date.parse(info.uploadedAt))
      ? new Date(info.uploadedAt).toLocaleDateString()
      : null;

  const showInfo = async () => {
    setInfoOpen(true);
    setInfoError(null);
    setShowLocalDetails(false);
    if (info) return;
    const cachedInfo = source.sourceUrl
      ? getCachedMediaInfo(source.sourceUrl)
      : null;
    if (cachedInfo) {
      setInfo(cachedInfo);
      return;
    }
    if (!source.sourceUrl) {
      if (source.localFileDetails) {
        setShowLocalDetails(true);
      } else {
        setInfoError(
          "Analyzed media details are not available for this source.",
        );
      }
      return;
    }

    setInfoLoading(true);
    try {
      const result = await getServices().media.analyze(source.sourceUrl);
      cacheMediaInfo(result);
      setInfo(result);
    } catch (caughtError) {
      setInfoError(
        errorMessage(caughtError, "Could not load media information."),
      );
    } finally {
      setInfoLoading(false);
    }
  };

  const persistPlaylists = (next: SavedMediaPlaylist[]) => {
    try {
      saveMediaPlaylists(next);
      setPlaylistState({ playlists: next, error: null });
    } catch (caughtError) {
      setPlaylistState((current) => ({
        ...current,
        error: errorMessage(caughtError, "Could not save media playlists."),
      }));
    }
  };

  const togglePlaylist = (playlist: SavedMediaPlaylist) => {
    if (!mediaId) return;
    persistPlaylists(
      playlistState.playlists.map((item) =>
        item.id === playlist.id
          ? {
              ...item,
              mediaIds: item.mediaIds.includes(mediaId)
                ? item.mediaIds.filter((id) => id !== mediaId)
                : [...item.mediaIds, mediaId],
            }
          : item,
      ),
    );
  };

  const createPlaylist = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const title = playlistTitle.trim();
    if (!title || !mediaId) return;
    const next = [
      {
        id: createId(),
        title,
        mediaIds: [mediaId],
        createdAt: new Date().toISOString(),
      },
      ...playlistState.playlists,
    ];
    persistPlaylists(next);
    setPlaylistTitle("");
  };

  const deletePlaylist = (playlist: SavedMediaPlaylist) => {
    if (!window.confirm(`Delete "${playlist.title}" media playlist?`)) return;
    persistPlaylists(
      playlistState.playlists.filter((item) => item.id !== playlist.id),
    );
  };

  const shareMedia = async () => {
    try {
      await shareMediaSource(source);
      toast.success("Media sharing options opened.");
    } catch (caughtError) {
      if (caughtError instanceof Error && caughtError.name === "AbortError") {
        return;
      }
      toast.error(errorMessage(caughtError, "Could not share this media."));
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="More media actions"
              className={
                source.element === "video"
                  ? "text-white hover:bg-white/20 hover:text-white"
                  : undefined
              }
            />
          }
        >
          <MoreVertical />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => void shareMedia()}>
            <Share2 />
            Share media
          </DropdownMenuItem>
          {source.element === "video" && onPlayAsAudio && (
            <DropdownMenuItem onClick={onPlayAsAudio}>
              <AudioLines />
              Play as audio
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onClick={() => void showInfo()}>
            <Info />
            {source.element === "video" ? "Video info" : "Media info"}
          </DropdownMenuItem>
          <DropdownMenuItem
            disabled={!mediaId}
            onClick={() => setPlaylistOpen(true)}
          >
            <ListPlus />
            Save to playlist
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={infoOpen} onOpenChange={setInfoOpen}>
        <DialogContent className="max-h-[85dvh] max-w-3xl overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Media information</DialogTitle>
            <DialogDescription>
              {showLocalDetails
                ? "File details provided by the device media library."
                : "Details from MediaDock’s media analyzer."}
            </DialogDescription>
          </DialogHeader>
          {infoLoading && (
            <p role="status" className="text-sm text-muted-foreground">
              Loading analyzed media information…
            </p>
          )}
          {infoError && (
            <p role="alert" className="text-sm text-destructive">
              {infoError}
            </p>
          )}
          {showLocalDetails && source.localFileDetails && (
            <div className="space-y-3">
              <div>
                <h3 className="font-semibold">{source.title}</h3>
                <p className="text-sm text-muted-foreground">
                  {source.creator || "Unknown creator"} ·{" "}
                  {formatDuration(source.localFileDetails.durationSec)}
                </p>
              </div>
              <dl className="grid gap-2 text-sm sm:grid-cols-2">
                <div>
                  <dt className="text-muted-foreground">Filename</dt>
                  <dd className="break-all">
                    {source.localFileDetails.filename}
                  </dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">Format</dt>
                  <dd>{source.localFileDetails.mimeType}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground">File size</dt>
                  <dd>{formatBytes(source.localFileDetails.sizeBytes)}</dd>
                </div>
              </dl>
            </div>
          )}
          {info && (
            <div className="space-y-4">
              <div>
                <h3 className="font-semibold">{info.title}</h3>
                <p className="text-sm text-muted-foreground">
                  {info.creator} · {PLATFORM_LABEL[info.platform]} ·{" "}
                  {formatDuration(info.durationSec)}
                </p>
                <p className="text-xs text-muted-foreground">
                  {info.viewCount === undefined
                    ? ""
                    : `${new Intl.NumberFormat().format(info.viewCount)} views`}
                  {uploadedAt ? ` · Published ${uploadedAt}` : ""}
                </p>
              </div>
              {info.description && (
                <p className="max-h-48 overflow-y-auto whitespace-pre-wrap text-sm text-muted-foreground">
                  {info.description}
                </p>
              )}
              <div className="space-y-2">
                <h4 className="text-sm font-semibold">
                  Available formats ({info.formats.length})
                </h4>
                {info.formats.length > 0 ? (
                  <div className="max-h-56 space-y-1 overflow-y-auto">
                    {info.formats.map((format) => (
                      <div
                        key={format.formatId}
                        className="flex flex-wrap justify-between gap-x-4 gap-y-1 rounded-md border border-border px-3 py-2 text-xs"
                      >
                        <span className="font-medium">
                          {format.kind.toUpperCase()} ·{" "}
                          {format.container.toUpperCase()}
                          {format.height ? ` · ${format.height}p` : ""}
                        </span>
                        <span className="text-muted-foreground">
                          {[
                            format.videoCodec,
                            format.audioCodec,
                            format.bitrateKbps
                              ? `${format.bitrateKbps} kbps`
                              : undefined,
                            format.note,
                          ]
                            .filter(Boolean)
                            .join(" · ") || format.formatId}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-sm text-muted-foreground">
                    No format details were returned by the analyzer.
                  </p>
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={playlistOpen} onOpenChange={setPlaylistOpen}>
        <DialogContent className="max-h-[85dvh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Save to media playlist</DialogTitle>
            <DialogDescription>
              Media playlists contain saved media-library items. They are kept
              separate from imported M3U channel catalogs.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={createPlaylist} className="flex gap-2">
            <input
              value={playlistTitle}
              onChange={(event) => setPlaylistTitle(event.target.value)}
              aria-label="New media playlist name"
              placeholder="Playlist name"
              className="h-10 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 text-sm"
              maxLength={80}
            />
            <Button type="submit" disabled={!playlistTitle.trim() || !mediaId}>
              <Plus />
              Create
            </Button>
          </form>
          {playlistState.error && (
            <p role="alert" className="text-sm text-destructive">
              {playlistState.error}
            </p>
          )}
          {playlistState.playlists.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No media playlists yet. Create one above.
            </p>
          ) : (
            <div className="divide-y divide-border">
              {playlistState.playlists.map((playlist) => {
                const containsMedia = Boolean(
                  mediaId && playlist.mediaIds.includes(mediaId),
                );
                return (
                  <div
                    key={playlist.id}
                    className="flex items-center gap-3 py-2"
                  >
                    <label className="flex min-w-0 flex-1 items-center gap-3 text-sm">
                      <input
                        type="checkbox"
                        checked={containsMedia}
                        onChange={() => togglePlaylist(playlist)}
                        disabled={!mediaId}
                      />
                      <span className="min-w-0 truncate">{playlist.title}</span>
                      <span className="text-xs text-muted-foreground">
                        {playlist.mediaIds.length} items
                      </span>
                    </label>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Delete ${playlist.title} media playlist`}
                      onClick={() => deletePlaylist(playlist)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
          {!mediaId && (
            <p role="status" className="text-sm text-muted-foreground">
              This temporary media source cannot be saved to a playlist.
            </p>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
