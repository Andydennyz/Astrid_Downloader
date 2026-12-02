import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Capacitor } from "@capacitor/core";
import {
  AudioLines,
  ChevronLeft,
  Clapperboard,
  FolderOpen,
  FolderInput,
  HardDrive,
  Heart,
  ListVideo,
  MoreVertical,
  Pencil,
  Play,
  Copy,
  Share2,
  Trash2,
  RefreshCw,
  Search,
} from "lucide-react";
import { toast } from "sonner";
import { PageContainer, Panel } from "@/components/layout.tsx";
import MediaPlayerDialog from "@/components/media-player-dialog.tsx";
import MediaThumb from "@/components/media-thumb.tsx";
import DataLoadError from "@/components/data-load-error.tsx";
import { Button, buttonVariants } from "@/components/ui/button.tsx";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog.tsx";
import { Skeleton } from "@/components/ui/skeleton.tsx";
import ViewModeToggle, {
  type ViewMode,
} from "@/components/view-mode-toggle.tsx";
import { formatBytes, formatDuration } from "@/lib/format.ts";
import { groupDeviceMediaByPath } from "@/lib/device-media-view.ts";
import { loadPlaylists } from "@/services/playlist-storage.ts";
import { useAudioFavorites } from "@/hooks/use-audio-favorites.ts";
import {
  copyDeviceMedia,
  deleteDeviceMedia,
  checkDeviceMediaAccess,
  listDeviceMedia,
  moveDeviceMedia,
  renameDeviceMedia,
  requestDeviceMediaAccess,
  shareDeviceMedia,
  type DeviceMediaAccess,
  type DeviceMediaItem,
  type DeviceMediaKind,
  type DeviceMediaSort,
} from "@/services/device-media.ts";
import type { MediaPlaybackSource, MediaQueueItem } from "@/services/types.ts";
import { errorMessage } from "@/services/errors.ts";

export const Route = createFileRoute("/_app/device-media")({
  head: () => ({ meta: [{ title: "Device Media · MediaDock" }] }),
  component: DeviceMediaPage,
});

const PAGE_SIZE = 30;

function subscribeToPlatform() {
  return () => {};
}

function isAndroidPlatform() {
  return Capacitor.getPlatform() === "android";
}

export function DeviceMediaPage() {
  const isAndroid = useSyncExternalStore(
    subscribeToPlatform,
    isAndroidPlatform,
    () => false,
  );
  const [kind, setKind] = useState<DeviceMediaKind>("video");
  const [audioTab, setAudioTab] = useState<"songs" | "albums" | "playlist">(
    "albums",
  );
  const [sortBy, setSortBy] = useState<DeviceMediaSort>("newest");
  const [viewMode, setViewMode] = useState<ViewMode>("grid");
  const [selectedFolder, setSelectedFolder] = useState<string | null>(null);
  const [access, setAccess] = useState<DeviceMediaAccess | null>(null);
  const [items, setItems] = useState<DeviceMediaItem[]>([]);
  const [query, setQuery] = useState("");
  const [offset, setOffset] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<unknown>(null);
  const [playbackSource, setPlaybackSource] =
    useState<MediaPlaybackSource | null>(null);
  const [actionItem, setActionItem] = useState<DeviceMediaItem | null>(null);
  const [actionMode, setActionMode] = useState<
    "menu" | "rename" | "move" | "copy" | "delete"
  >("menu");
  const [actionFilename, setActionFilename] = useState("");
  const [destinationPath, setDestinationPath] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const { favorites, error: favoriteError, toggle: toggleFavorite } =
    useAudioFavorites();
  const { playlists, playlistError } = useMemo(() => {
    if (kind !== "audio" || audioTab !== "playlist") {
      return { playlists: [], playlistError: null };
    }
    try {
      return { playlists: loadPlaylists(), playlistError: null };
    } catch (caughtError) {
      return {
        playlists: [],
        playlistError:
          caughtError instanceof Error
            ? caughtError.message
            : "Saved playlists could not be loaded.",
      };
    }
  }, [audioTab, kind]);
  const loadMoreRef = useRef<HTMLDivElement>(null);
  const loadingPage = useRef(false);

  const loadPage = useCallback(
    async (
      nextKind: DeviceMediaKind,
      nextOffset: number,
      append: boolean,
      nextSort = sortBy,
    ) => {
      if (loadingPage.current) return;
      loadingPage.current = true;
      setLoading(true);
      setError(null);
      try {
        const page = await listDeviceMedia({
          kind: nextKind,
          offset: nextOffset,
          limit: PAGE_SIZE,
          ...(nextKind === "audio" ? { sort: nextSort } : {}),
        });
        setItems((current) =>
          append ? [...current, ...page.items] : page.items,
        );
        setOffset(page.nextOffset);
        setHasMore(page.hasMore);
      } catch (caughtError) {
        setError(caughtError);
      } finally {
        loadingPage.current = false;
        setLoading(false);
      }
    },
    [sortBy],
  );

  useEffect(() => {
    const sentinel = loadMoreRef.current;
    if (!sentinel || !hasMore || loading) return;
    const loadMore = () => {
      if (sentinel.getBoundingClientRect().top <= window.innerHeight + 240) {
        void loadPage(kind, offset, true, sortBy);
      }
    };
    if (typeof IntersectionObserver !== "undefined") {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((entry) => entry.isIntersecting)) {
            void loadPage(kind, offset, true, sortBy);
          }
        },
        { rootMargin: "240px" },
      );
      observer.observe(sentinel);
      return () => observer.disconnect();
    }
    window.addEventListener("scroll", loadMore);
    window.addEventListener("resize", loadMore);
    loadMore();
    return () => {
      window.removeEventListener("scroll", loadMore);
      window.removeEventListener("resize", loadMore);
    };
  }, [hasMore, kind, loadPage, loading, offset, sortBy]);

  const requestAccessAndLoad = useCallback(
    async (nextKind: DeviceMediaKind) => {
      setLoading(true);
      setError(null);
      try {
        const permission = await requestDeviceMediaAccess();
        setAccess(permission);
        const selectedKind =
          nextKind === "video" && permission.videoGranted
            ? "video"
            : nextKind === "audio" && permission.audioGranted
              ? "audio"
              : permission.videoGranted
                ? "video"
                : permission.audioGranted
                  ? "audio"
                  : null;
        if (permission.granted && selectedKind) {
          setKind(selectedKind);
          await loadPage(selectedKind, 0, false);
        } else {
          setItems([]);
        }
      } catch (caughtError) {
        setError(caughtError);
      } finally {
        setLoading(false);
      }
    },
    [loadPage],
  );

  useEffect(() => {
    if (!isAndroid) return;

    let active = true;
    void checkDeviceMediaAccess()
      .then((permission) => {
        if (!active) return;
        setAccess(permission);
        const initialKind = permission.videoGranted
          ? "video"
          : permission.audioGranted
            ? "audio"
            : null;
        if (initialKind) {
          setKind(initialKind);
          return loadPage(initialKind, 0, false);
        }
      })
      .catch((caughtError: unknown) => {
        if (active) setError(caughtError);
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [isAndroid, loadPage]);

  const visible = useMemo(() => {
    const search = query.trim().toLowerCase();
    return items.filter((item) =>
      `${item.title} ${item.creator} ${item.filename} ${item.relativePath}`
        .toLowerCase()
        .includes(search),
    );
  }, [items, query]);
  const groupedItems = useMemo(
    () => groupDeviceMediaByPath(visible),
    [visible],
  );
  const likedItems = useMemo(
    () => visible.filter((item) => favorites.includes(item.id)),
    [favorites, visible],
  );
  const showFolders = kind === "video" || audioTab === "albums";
  const selectedGroup = groupedItems.find(
    (group) => group.path === selectedFolder,
  );
  const audioQueue = useMemo(
    () =>
      visible
        .filter(
          (item) =>
            item.kind === "audio" &&
            (audioTab !== "playlist" || favorites.includes(item.id)),
        )
        .map(toQueueItem),
    [audioTab, favorites, visible],
  );
  const videoQueue = useMemo(
    () => visible.filter((item) => item.kind === "video").map(toQueueItem),
    [visible],
  );

  const openMedia = useCallback((item: DeviceMediaItem) => {
    setPlaybackSource({
      url: item.uri,
      title: item.title,
      element: item.kind,
      isHls: false,
      playbackId: item.id,
      creator: item.creator,
      thumbnailUrl: item.thumbnailUrl,
      localFileDetails: {
        filename: item.filename,
        mimeType: item.mimeType,
        durationSec: item.durationSec,
        sizeBytes: item.sizeBytes,
      },
    });
  }, []);

  const openActions = useCallback((item: DeviceMediaItem) => {
    setActionItem(item);
    setActionMode("menu");
    setActionFilename(item.filename);
    setDestinationPath(
      item.relativePath || (item.kind === "video" ? "Movies/" : "Music/"),
    );
  }, []);

  const closeActions = useCallback(
    (open: boolean) => {
      if (!open && !actionBusy) setActionItem(null);
    },
    [actionBusy],
  );

  const runDeviceMediaAction = async () => {
    if (!actionItem || actionBusy) return;
    setActionBusy(true);
    try {
      if (actionMode === "delete") {
        const result = await deleteDeviceMedia(actionItem.id);
        if (!result.deleted)
          throw new Error("Android could not delete this file.");
        toast.success("Media deleted");
      } else if (actionMode === "rename") {
        const name = actionFilename.trim();
        if (!name || name.includes("/") || name.includes("\\")) {
          throw new Error("Enter a valid file name.");
        }
        await renameDeviceMedia(actionItem.id, name);
        toast.success("Media renamed");
      } else if (actionMode === "move") {
        if (!destinationPath) throw new Error("Choose a destination folder.");
        await moveDeviceMedia(actionItem.id, destinationPath);
        toast.success("Media moved");
      } else if (actionMode === "copy") {
        if (!destinationPath) throw new Error("Choose a destination folder.");
        await copyDeviceMedia(
          actionItem.id,
          actionFilename.trim() || `Copy of ${actionItem.filename}`,
          destinationPath,
        );
        toast.success("Media copied");
      }
      setActionItem(null);
      await loadPage(kind, 0, false);
    } catch (caughtError) {
      toast.error(
        errorMessage(caughtError, "Could not update this media file."),
      );
    } finally {
      setActionBusy(false);
    }
  };

  const shareDeviceItem = async (item: DeviceMediaItem) => {
    setActionItem(null);
    try {
      await shareDeviceMedia(item.id);
    } catch (caughtError) {
      toast.error(errorMessage(caughtError, "Could not share this media."));
    }
  };

  const copyMediaPath = async (item: DeviceMediaItem) => {
    try {
      await navigator.clipboard.writeText(
        `${item.relativePath}${item.filename}`,
      );
      toast.success("Media path copied");
    } catch (caughtError) {
      toast.error(errorMessage(caughtError, "Could not copy the media path."));
    }
  };

  const resolveQueueItem = useCallback(
    (queueItem: MediaQueueItem): MediaPlaybackSource | null => {
      const item = items.find((candidate) => candidate.id === queueItem.id);
      if (!item) return null;
      return {
        url: item.uri,
        title: item.title,
        element: item.kind,
        isHls: false,
        playbackId: item.id,
        creator: item.creator,
        thumbnailUrl: item.thumbnailUrl,
        localFileDetails: {
          filename: item.filename,
          mimeType: item.mimeType,
          durationSec: item.durationSec,
          sizeBytes: item.sizeBytes,
        },
      };
    },
    [items],
  );

  const changeKind = (nextKind: "video" | "audio") => {
    setKind(nextKind);
    setSelectedFolder(null);
    setItems([]);
    setOffset(0);
    setHasMore(false);
    if (access) void loadPage(nextKind, 0, false);
  };

  const changeAudioTab = (nextTab: "songs" | "albums" | "playlist") => {
    setAudioTab(nextTab);
    setSelectedFolder(null);
    setQuery("");
  };

  const changeSort = (nextSort: DeviceMediaSort) => {
    setSortBy(nextSort);
    setSelectedFolder(null);
    setItems([]);
    setOffset(0);
    setHasMore(false);
    void loadPage(kind, 0, false, nextSort);
  };

  if (!isAndroid) {
    return (
      <PageContainer>
        <Panel className="px-5 py-10 text-center">
          <HardDrive className="mx-auto size-8 text-muted-foreground" />
          <h2 className="mt-3 font-display text-xl font-semibold">
            Device media
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            Browsing the phone’s local audio and video library is available in
            the Android app.
          </p>
        </Panel>
      </PageContainer>
    );
  }

  return (
    <PageContainer className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-muted-foreground">
            Audio and video on this phone
          </p>
          <h2 className="font-display text-2xl font-semibold tracking-tight">
            Device media
          </h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div
            role="group"
            aria-label="Device media type"
            className="flex gap-1 rounded-full border border-border bg-card/70 p-1"
          >
            {(["video", "audio"] as const).map((filter) => (
              <Button
                key={filter}
                type="button"
                size="sm"
                variant={kind === filter ? "secondary" : "outline"}
                aria-pressed={kind === filter}
                disabled={
                  loading ||
                  !access?.granted ||
                  (filter === "video" && !access.videoGranted) ||
                  (filter === "audio" && !access.audioGranted)
                }
                onClick={() => changeKind(filter)}
              >
                {filter === "video" ? <Clapperboard /> : <AudioLines />}
                {filter === "video" ? "Videos" : "Audio"}
              </Button>
            ))}
          </div>
          <ViewModeToggle value={viewMode} onChange={setViewMode} />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Refresh device media"
            disabled={loading}
            onClick={() => {
              if (access) void loadPage(kind, 0, false);
              else void requestAccessAndLoad(kind);
            }}
          >
            <RefreshCw className={loading ? "animate-spin" : ""} />
          </Button>
        </div>
      </div>

      {kind === "audio" && (
        <div
          role="tablist"
          aria-label="Audio library views"
          className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-full border border-border bg-card/70 p-1"
        >
          {(
            [
              ["songs", "Songs"],
              ["albums", "Albums"],
              ["playlist", "Playlist"],
            ] as const
          ).map(([tab, label]) => (
            <Button
              key={tab}
              type="button"
              size="sm"
              variant={audioTab === tab ? "secondary" : "ghost"}
              role="tab"
              aria-selected={audioTab === tab}
              onClick={() => changeAudioTab(tab)}
            >
              {tab === "playlist" && <ListVideo />}
              {label}
            </Button>
          ))}
        </div>
      )}

      <Panel>
        <div className="flex flex-col gap-3 px-5 py-4 sm:flex-row sm:items-center">
          <div className="relative min-w-0 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              aria-label="Search device media"
              placeholder="Search by title, artist or file name"
              className="h-10 w-full rounded-xl border border-border bg-background pr-3 pl-9 text-sm placeholder:text-muted-foreground/65 focus:border-primary"
            />
          </div>
          {kind === "audio" && (
            <label className="flex h-10 items-center gap-2 rounded-xl border border-border bg-background px-3 text-sm text-muted-foreground">
              <span>Sort by</span>
              <select
                aria-label="Sort by"
                value={sortBy}
                disabled={loading}
                onChange={(event) =>
                  changeSort(event.target.value as DeviceMediaSort)
                }
                className="max-w-40 bg-transparent text-foreground outline-none"
              >
                <option value="newest">Newest date first</option>
                <option value="oldest">Oldest date first</option>
                <option value="largest">Largest first</option>
                <option value="smallest">Smallest first</option>
                <option value="name-asc">Name A → Z</option>
                <option value="name-desc">Name Z → A</option>
              </select>
            </label>
          )}
          {items.length > 0 && (
            <span className="text-sm text-muted-foreground">
              {items.length}{" "}
              {kind === "audio"
                ? audioTab === "albums"
                  ? "tracks"
                  : "songs"
                : "videos"}
            </span>
          )}
        </div>

        {kind === "audio" && favoriteError && (
          <p role="alert" className="px-5 pb-3 text-sm text-destructive">
            {favoriteError}
          </p>
        )}

        {error ? (
          <div className="px-5 pb-5">
            <DataLoadError
              error={error}
              onRetry={() => void requestAccessAndLoad(kind)}
            />
          </div>
        ) : !access?.granted && !loading ? (
          <div className="px-5 pb-6 text-center">
            <div className="rounded-2xl border border-dashed border-border bg-muted/20 px-4 py-8">
              <HardDrive className="mx-auto size-8 text-muted-foreground" />
              <h3 className="mt-3 font-semibold">
                Allow access to device media
              </h3>
              <p className="mx-auto mt-1 max-w-lg text-sm text-muted-foreground">
                MediaDock only reads audio and video items to show them here.
                You can change this permission any time in Android settings.
              </p>
              <Button
                type="button"
                className="mt-4"
                disabled={loading}
                onClick={() => void requestAccessAndLoad(kind)}
              >
                {loading ? "Requesting access…" : "Allow access"}
              </Button>
            </div>
          </div>
        ) : loading && items.length === 0 ? (
          <div className="grid grid-cols-2 gap-3 px-4 pb-5 sm:gap-4 sm:px-5 md:grid-cols-3 2xl:grid-cols-4">
            {Array.from({ length: 6 }).map((_, index) => (
              <Skeleton key={index} className="h-72 rounded-2xl" />
            ))}
          </div>
        ) : visible.length === 0 &&
          !(kind === "audio" && audioTab === "playlist") ? (
          <div className="px-5 pb-6">
            <div className="rounded-2xl border border-dashed border-border bg-muted/20 px-4 py-10 text-center text-sm text-muted-foreground">
              {items.length === 0
                ? "No local media found for this selection."
                : "No device media matches your search."}
            </div>
          </div>
        ) : (
          <>
            {kind === "audio" && audioTab === "playlist" ? (
              <div className="space-y-6 px-5 pb-5">
                <section className="space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <h3 className="font-semibold">Saved playlists</h3>
                      <p className="text-xs text-muted-foreground">
                        {playlists.length} saved playlists
                      </p>
                    </div>
                    <a
                      href="/playlists"
                      className={buttonVariants({ size: "sm", variant: "outline" })}
                    >
                      <ListVideo />
                      Manage playlists
                    </a>
                  </div>
                  {playlistError ? (
                    <p role="alert" className="text-sm text-destructive">
                      {playlistError}
                    </p>
                  ) : playlists.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground">
                      No saved playlists yet. Add one from Manage playlists.
                    </p>
                  ) : (
                    <div className="grid gap-2 sm:grid-cols-2">
                      {playlists.map((playlist) => (
                        <a
                          key={playlist.id}
                          href="/playlists"
                          className="flex min-w-0 items-center gap-3 rounded-xl border border-border bg-card/60 p-3 transition-colors hover:border-primary/40"
                        >
                          <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                            <ListVideo className="size-5" />
                          </span>
                          <span className="min-w-0">
                            <span className="block truncate text-sm font-medium">
                              {playlist.title}
                            </span>
                            <span className="block text-xs text-muted-foreground">
                              {playlist.channels.length} channels
                            </span>
                          </span>
                        </a>
                      ))}
                    </div>
                  )}
                </section>

                <section className="space-y-3">
                  <div className="flex items-center gap-2">
                    <Heart className="size-4 text-rose-500" />
                    <h3 className="font-semibold">Liked songs</h3>
                    <span className="text-xs text-muted-foreground">
                      {favorites.length}
                    </span>
                  </div>
                  {likedItems.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-border px-4 py-5 text-center text-sm text-muted-foreground">
                      Tap the heart on a song to add it here.
                    </p>
                  ) : (
                    <div
                      className={
                        viewMode === "grid"
                          ? "grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-3 2xl:grid-cols-4"
                          : "flex flex-col gap-3"
                      }
                    >
                      {likedItems.map((item) => (
                        <DeviceMediaCard
                          key={item.id}
                          item={item}
                          viewMode={viewMode}
                          onOpen={openMedia}
                          onActions={openActions}
                          isFavorite
                          onToggleFavorite={() => toggleFavorite(item.id)}
                        />
                      ))}
                    </div>
                  )}
                </section>
              </div>
            ) : selectedFolder === null && showFolders ? (
              <div
                className={
                  viewMode === "grid"
                    ? "grid grid-cols-2 gap-3 px-4 pb-5 sm:gap-4 sm:px-5 md:grid-cols-3 2xl:grid-cols-4"
                    : "flex flex-col gap-3 px-4 pb-5 sm:px-5"
                }
              >
                {groupedItems.map((group) => {
                  const cover = group.items[0];
                  if (!cover) return null;
                  return (
                    <article
                      key={group.path}
                      className="overflow-hidden rounded-2xl border border-border bg-card/70 shadow-sm transition-colors hover:border-primary/35"
                    >
                      <div
                        role="button"
                        tabIndex={0}
                        aria-label={`Open folder ${group.path}`}
                        className={`group flex w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${
                          viewMode === "grid"
                            ? "flex-col"
                            : "flex-row items-stretch"
                        }`}
                        onClick={() => setSelectedFolder(group.path)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            setSelectedFolder(group.path);
                          }
                        }}
                      >
                        <div className="relative block shrink-0">
                          <MediaThumb
                            src={cover.thumbnailUrl}
                            alt={`${group.path} media`}
                            kind={cover.kind}
                            className={viewMode === "grid" ? "w-full" : "w-36"}
                          />
                          <span className="pointer-events-none absolute right-2 bottom-2 grid size-8 place-items-center rounded-lg bg-black/65 text-white">
                            <FolderOpen className="size-4" />
                          </span>
                        </div>
                        <span className="flex min-w-0 flex-1 flex-col justify-center gap-1.5 p-3">
                          <span
                            className="block truncate text-sm font-semibold"
                            title={group.path}
                          >
                            {group.path === "Unsorted"
                              ? "Other media"
                              : group.path.replace(/\//g, " / ")}
                          </span>
                          <span className="block text-xs text-muted-foreground">
                            {group.items.length}{" "}
                            {kind === "audio" ? "tracks" : "videos"} ·{" "}
                            {formatBytes(group.sizeBytes)}
                          </span>
                        </span>
                      </div>
                    </article>
                  );
                })}
              </div>
            ) : selectedFolder === null ? (
              <div
                className={
                  viewMode === "grid"
                    ? "grid grid-cols-2 gap-3 px-4 pb-5 sm:gap-4 sm:px-5 md:grid-cols-3 2xl:grid-cols-4"
                    : "flex flex-col gap-3 px-4 pb-5 sm:px-5"
                }
              >
                {visible.map((item) => (
                  <DeviceMediaCard
                    key={item.id}
                    item={item}
                    viewMode={viewMode}
                    onOpen={openMedia}
                    onActions={openActions}
                    isFavorite={favorites.includes(item.id)}
                    onToggleFavorite={() => toggleFavorite(item.id)}
                  />
                ))}
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center gap-2 px-4 pt-3 sm:px-5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => setSelectedFolder(null)}
                  >
                    <ChevronLeft />
                    {kind === "audio" ? "Audio folders" : "Video folders"}
                  </Button>
                  <span className="min-w-0 truncate text-sm font-medium text-muted-foreground">
                    {selectedFolder.replace(/\//g, " / ")}
                  </span>
                </div>
                {selectedGroup ? (
                  <div
                    className={
                      viewMode === "grid"
                        ? "grid grid-cols-2 gap-3 px-4 py-4 sm:gap-4 sm:px-5 md:grid-cols-3 2xl:grid-cols-4"
                        : "flex flex-col gap-3 px-4 py-4 sm:px-5"
                    }
                  >
                    {selectedGroup.items.map((item) => (
                      <DeviceMediaCard
                        key={item.id}
                        item={item}
                        viewMode={viewMode}
                        onOpen={openMedia}
                        onActions={openActions}
                        isFavorite={favorites.includes(item.id)}
                        onToggleFavorite={() => toggleFavorite(item.id)}
                      />
                    ))}
                  </div>
                ) : (
                  <p className="px-5 py-8 text-center text-sm text-muted-foreground">
                    No media in this folder matches your search.
                  </p>
                )}
              </>
            )}
          </>
        )}
        {hasMore && (
          <div
            ref={loadMoreRef}
            role="status"
            aria-live="polite"
            className="px-5 pb-5 pt-2 text-center text-xs text-muted-foreground"
          >
            {loading ? "Loading more media…" : "Scroll to see more media"}
          </div>
        )}
      </Panel>
      <Dialog open={Boolean(actionItem)} onOpenChange={closeActions}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {actionItem
                ? `Media actions · ${actionItem.title}`
                : "Media actions"}
            </DialogTitle>
            <DialogDescription>
              Manage this file in your device media library.
            </DialogDescription>
          </DialogHeader>
          {actionItem && actionMode === "menu" && (
            <div className="grid gap-2">
              <Button
                type="button"
                variant="outline"
                className="justify-start"
                onClick={() => void shareDeviceItem(actionItem)}
              >
                <Share2 /> Share to another app
              </Button>
              <Button
                type="button"
                variant="outline"
                className="justify-start"
                onClick={() => setActionMode("rename")}
              >
                <Pencil /> Rename
              </Button>
              <Button
                type="button"
                variant="outline"
                className="justify-start"
                onClick={() => setActionMode("move")}
              >
                <FolderInput /> Move to folder
              </Button>
              <Button
                type="button"
                variant="outline"
                className="justify-start"
                onClick={() => {
                  setActionFilename(`Copy of ${actionItem.filename}`);
                  setActionMode("copy");
                }}
              >
                <Copy /> Copy to folder
              </Button>
              <Button
                type="button"
                variant="outline"
                className="justify-start"
                onClick={() => void copyMediaPath(actionItem)}
              >
                <Copy /> Copy file path
              </Button>
              <Button
                type="button"
                variant="destructive"
                className="justify-start"
                onClick={() => setActionMode("delete")}
              >
                <Trash2 /> Delete from device
              </Button>
            </div>
          )}
          {actionItem && actionMode === "rename" && (
            <div className="space-y-2">
              <label
                htmlFor="device-media-rename"
                className="text-sm font-medium"
              >
                File name
              </label>
              <input
                id="device-media-rename"
                value={actionFilename}
                onChange={(event) => setActionFilename(event.target.value)}
                className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm"
                maxLength={240}
                autoFocus
              />
            </div>
          )}
          {actionItem && (actionMode === "move" || actionMode === "copy") && (
            <div className="space-y-3">
              {actionMode === "copy" && (
                <div className="space-y-2">
                  <label
                    htmlFor="device-media-copy-name"
                    className="text-sm font-medium"
                  >
                    New file name
                  </label>
                  <input
                    id="device-media-copy-name"
                    value={actionFilename}
                    onChange={(event) => setActionFilename(event.target.value)}
                    className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm"
                    maxLength={240}
                  />
                </div>
              )}
              <div className="space-y-2">
                <label
                  htmlFor="device-media-destination"
                  className="text-sm font-medium"
                >
                  Destination folder
                </label>
                <select
                  id="device-media-destination"
                  value={destinationPath}
                  onChange={(event) => setDestinationPath(event.target.value)}
                  className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm"
                >
                  {groupedItems.map((group) => (
                    <option
                      key={group.path}
                      value={
                        group.items[0]?.relativePath ||
                        (actionItem.kind === "video" ? "Movies/" : "Music/")
                      }
                    >
                      {group.path === "Unsorted" ? "Other media" : group.path}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
          {actionItem && actionMode === "delete" && (
            <p className="text-sm text-muted-foreground">
              This permanently deletes “{actionItem.filename}” from the phone.
              Android may ask you to confirm the change.
            </p>
          )}
          {actionMode !== "menu" && (
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                disabled={actionBusy}
                onClick={() => setActionMode("menu")}
              >
                Back
              </Button>
              <Button
                type="button"
                variant={actionMode === "delete" ? "destructive" : "default"}
                disabled={actionBusy}
                onClick={() => void runDeviceMediaAction()}
              >
                {actionBusy
                  ? "Working…"
                  : actionMode === "delete"
                    ? "Delete permanently"
                    : actionMode === "rename"
                      ? "Save name"
                      : actionMode === "move"
                        ? "Move"
                        : "Copy"}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
      {access?.videoSelectedOnly && (
        <p className="text-xs text-muted-foreground">
          Android granted access to selected videos only; only those items
          appear in this library.
        </p>
      )}
      {playbackSource && (
        <MediaPlayerDialog
          source={playbackSource}
          audioQueue={audioQueue}
          videoQueue={videoQueue}
          resolveQueueItem={resolveQueueItem}
          onClose={() => setPlaybackSource(null)}
        />
      )}
    </PageContainer>
  );
}

function DeviceMediaCard({
  item,
  viewMode,
  onOpen,
  onActions,
  isFavorite,
  onToggleFavorite,
}: {
  item: DeviceMediaItem;
  viewMode: ViewMode;
  onOpen: (item: DeviceMediaItem) => void;
  onActions: (item: DeviceMediaItem) => void;
  isFavorite: boolean;
  onToggleFavorite: () => void;
}) {
  const longPressTimer = useRef<number | null>(null);
  const longPressTriggered = useRef(false);
  const clearLongPress = () => {
    if (longPressTimer.current !== null) {
      window.clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };
  useEffect(
    () => () => {
      if (longPressTimer.current !== null) {
        window.clearTimeout(longPressTimer.current);
      }
    },
    [],
  );

  return (
    <article className="relative overflow-hidden rounded-2xl border border-border bg-card/70 shadow-sm transition-colors hover:border-primary/35">
      <div
        role="button"
        tabIndex={0}
        aria-label={`${item.kind === "video" ? "Watch" : "Listen to"} ${item.title}`}
        className={`group flex w-full text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary ${
          viewMode === "grid" ? "flex-col" : "flex-row items-stretch"
        }`}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          longPressTriggered.current = false;
          clearLongPress();
          longPressTimer.current = window.setTimeout(() => {
            longPressTriggered.current = true;
            onActions(item);
          }, 550);
        }}
        onPointerUp={clearLongPress}
        onPointerLeave={clearLongPress}
        onPointerCancel={clearLongPress}
        onContextMenu={(event) => {
          event.preventDefault();
          longPressTriggered.current = true;
          clearLongPress();
          onActions(item);
        }}
        onClick={() => {
          if (longPressTriggered.current) {
            longPressTriggered.current = false;
            return;
          }
          onOpen(item);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onOpen(item);
          }
        }}
      >
        <div className="relative block shrink-0">
          <MediaThumb
            src={item.thumbnailUrl}
            alt={item.title}
            kind={item.kind}
            badge={formatDuration(item.durationSec)}
            className={
              viewMode === "grid"
                ? "w-full"
                : item.kind === "audio"
                  ? "w-28"
                  : "w-36"
            }
          />
          <span className="pointer-events-none absolute inset-0 grid place-items-center bg-black/0 text-white transition-colors group-hover:bg-black/25 group-focus-visible:bg-black/25">
            <Play className="size-9 fill-current opacity-0 drop-shadow transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100" />
          </span>
        </div>
        <span className="flex min-w-0 flex-1 flex-col justify-between gap-2.5 p-3">
          <span className="block min-w-0">
            <span className="block truncate text-sm font-semibold leading-snug">
              {item.title}
            </span>
            <span className="mt-1 block truncate text-xs text-muted-foreground">
              {item.creator}
            </span>
          </span>
          <span className="block truncate text-[11px] text-muted-foreground">
            {item.filename}
          </span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-muted-foreground">
            <span className="uppercase">
              {item.mimeType.split("/").pop() ?? item.kind}
            </span>
            <span>{formatDuration(item.durationSec)}</span>
            <span>{formatBytes(item.sizeBytes)}</span>
          </span>
          <span className="inline-flex w-fit items-center gap-1.5 rounded-lg bg-primary/10 px-2.5 py-1.5 text-xs font-medium text-primary">
            {item.kind === "video" ? (
              <Clapperboard className="size-3.5" />
            ) : (
              <AudioLines className="size-3.5" />
            )}
            {item.kind === "video" ? "Watch video" : "Listen"}
          </span>
        </span>
      </div>
      {item.kind === "audio" && (
        <Button
          type="button"
          variant="secondary"
          size="icon-sm"
          aria-label={
            isFavorite
              ? `Remove ${item.title} from favorites`
              : `Add ${item.title} to favorites`
          }
          aria-pressed={isFavorite}
          className="absolute top-2 right-12 z-10 bg-background/90 shadow-md"
          onClick={(event) => {
            event.stopPropagation();
            onToggleFavorite();
          }}
        >
          <Heart className={isFavorite ? "fill-current text-rose-500" : ""} />
        </Button>
      )}
      <Button
        type="button"
        variant="secondary"
        size="icon-sm"
        aria-label={`Actions for ${item.title}`}
        className="absolute top-2 right-2 z-10 bg-background/90 shadow-md"
        onClick={(event) => {
          event.stopPropagation();
          onActions(item);
        }}
      >
        <MoreVertical />
      </Button>
    </article>
  );
}

function toQueueItem(item: DeviceMediaItem): MediaQueueItem {
  return {
    id: item.id,
    kind: item.kind,
    filename: item.filename,
    title: item.title,
    creator: item.creator,
    thumbnailUrl: item.thumbnailUrl,
    localFileDetails: {
      filename: item.filename,
      mimeType: item.mimeType,
      durationSec: item.durationSec,
      sizeBytes: item.sizeBytes,
    },
  };
}
