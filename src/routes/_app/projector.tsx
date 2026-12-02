import { useEffect, useMemo, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  Camera,
  Copy,
  HardDrive,
  Link2,
  Lock,
  MonitorPlay,
  Pause,
  Play,
  QrCode,
  Radio,
  RefreshCw,
  Search,
  Users,
  X,
} from "lucide-react";
import QRCode from "qrcode";
import jsQR from "jsqr";
import { PageContainer, Panel, PanelHeader } from "@/components/layout.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Badge } from "@/components/ui/badge.tsx";
import MediaPlayer from "@/components/media-player.tsx";
import { formatBytes, formatDuration } from "@/lib/format.ts";
import { registerAndroidBackHandler } from "@/lib/back-navigation.ts";
import {
  checkDeviceMediaAccess,
  listDeviceMedia,
  requestDeviceMediaAccess,
  type DeviceMediaItem,
} from "@/services/device-media.ts";
import { MediaDockProjector } from "@/features/projector/native-projector.ts";
import {
  closeProjectorRoom,
  createProjectorRoom,
  ProjectorConnection,
} from "@/features/projector/projector-service.ts";
import {
  loadActiveRoom,
  loadRecentRooms,
  rememberRecentRoom,
  saveActiveRoom,
} from "@/features/projector/room-store.ts";
import type {
  PlaybackState,
  ProjectorRoom,
  StreamingMode,
  PlaybackPermissions,
  RoomVisibility,
} from "@/features/projector/types.ts";
import { createProjectorEvent } from "@/features/projector/protocol.ts";

export const Route = createFileRoute("/_app/projector")({
  head: () => ({ meta: [{ title: "Projector · MediaDock" }] }),
  component: ProjectorPage,
});

type View = "home" | "create" | "join" | "room";

function ProjectorPage() {
  const [room, setRoom] = useState<ProjectorRoom | null>(() =>
    loadActiveRoom(),
  );
  const [view, setView] = useState<View>(() =>
    loadActiveRoom() ? "room" : "home",
  );
  const [networkAddress, setNetworkAddress] = useState<string | null>(null);
  const [networkError, setNetworkError] = useState<string | null>(null);
  const [qrUrl, setQrUrl] = useState("");

  useEffect(
    () =>
      registerAndroidBackHandler(() => {
        if (view === "home") return false;
        setView("home");
        return true;
      }),
    [view],
  );

  useEffect(() => {
    void MediaDockProjector.getNetworkStatus()
      .then((status) => {
        setNetworkAddress(status.address);
        setNetworkError(
          status.reachable ? null : "No local network connection.",
        );
      })
      .catch(() =>
        setNetworkError("Native Projector networking is unavailable."),
      );
  }, []);

  useEffect(() => {
    if (!room) return;
    const payload = JSON.stringify({
      protocol: "mediadock-projector",
      protocolVersion: 1,
      roomId: room.roomId,
      roomCode: room.roomCode,
      hostAddress: room.hostAddress,
      port: room.port,
      token: room.token,
    });
    void QRCode.toDataURL(payload, {
      width: 240,
      margin: 1,
      color: { dark: "#091313", light: "#dffdf8" },
      errorCorrectionLevel: "M",
    })
      .then(setQrUrl)
      .catch(() => setQrUrl(""));
  }, [room]);

  const leaveRoom = async () => {
    if (room) {
      try {
        await closeProjectorRoom(room);
      } catch {
        await MediaDockProjector.stopServer();
      }
    }
    saveActiveRoom(null);
    setRoom(null);
    setView("home");
  };

  return (
    <PageContainer className="mx-auto flex max-w-[1180px] flex-col gap-5">
      {view === "home" && (
        <HomeView
          address={networkAddress}
          error={networkError}
          activeRoom={room}
          recentRooms={loadRecentRooms()}
          onCreate={() => setView("create")}
          onJoin={() => setView("join")}
          onOpenRoom={() => setView("room")}
        />
      )}
      {view === "create" && (
        <CreateRoomView
          onCancel={() => setView("home")}
          onCreated={(created) => {
            saveActiveRoom(created);
            rememberRecentRoom(created);
            setRoom(created);
            setView("room");
          }}
        />
      )}
      {view === "join" && (
        <JoinRoomView
          onCancel={() => setView("home")}
          onJoined={(joined) => {
            saveActiveRoom(joined);
            rememberRecentRoom(joined);
            setRoom(joined);
            setView("room");
          }}
        />
      )}
      {view === "room" && room && (
        <RoomView room={room} qrUrl={qrUrl} onLeave={() => void leaveRoom()} />
      )}
    </PageContainer>
  );
}

function HomeView({
  address,
  error,
  activeRoom,
  recentRooms,
  onCreate,
  onJoin,
  onOpenRoom,
}: {
  address: string | null;
  error: string | null;
  activeRoom: ProjectorRoom | null;
  recentRooms: ProjectorRoom[];
  onCreate: () => void;
  onJoin: () => void;
  onOpenRoom: () => void;
}) {
  return (
    <div className="flex flex-col gap-5">
      <div className="relative overflow-hidden rounded-[28px] border border-border/70 bg-[linear-gradient(135deg,rgba(20,84,79,.42),rgba(13,18,23,.78)_58%,rgba(6,10,13,.96))] px-5 py-7 md:px-8 md:py-9">
        <div className="pointer-events-none absolute -top-28 right-[-60px] size-72 rounded-full bg-primary/10 blur-3xl" />
        <div className="relative max-w-2xl">
          <Badge
            variant="outline"
            className="mb-4 border-primary/30 bg-primary/10 text-primary"
          >
            <Radio className="mr-1.5 size-3" />
            {address ? "Local network ready" : "Waiting for network"}
          </Badge>
          <h1 className="font-display text-3xl font-semibold tracking-tight md:text-5xl">
            Watch together.
            <span className="block text-primary">Stay perfectly in sync.</span>
          </h1>
          <p className="mt-3 max-w-xl text-sm leading-6 text-muted-foreground md:text-base">
            Create a private LAN room, stream a movie from this device, or share
            a verified local copy with friends on the same Wi-Fi.
          </p>
        </div>
        <div className="relative mt-7 grid gap-3 sm:grid-cols-2">
          <Button
            onClick={onCreate}
            className="h-14 justify-start gap-3 rounded-2xl px-5 text-base"
          >
            <MonitorPlay className="size-5" />
            <span className="flex-1 text-left">Create a room</span>
            <span className="text-primary-foreground/60">Host</span>
          </Button>
          <Button
            onClick={onJoin}
            variant="outline"
            className="h-14 justify-start gap-3 rounded-2xl px-5 text-base"
          >
            <Users className="size-5" />
            <span className="flex-1 text-left">Join a room</span>
            <span className="text-muted-foreground">Guest</span>
          </Button>
        </div>
        {error && (
          <p className="relative mt-3 rounded-xl border border-amber-500/25 bg-amber-500/10 px-3 py-2 text-sm text-amber-200">
            {error}
          </p>
        )}
      </div>

      {activeRoom && (
        <Panel>
          <div className="flex items-center justify-between gap-4 px-5 py-4">
            <div>
              <p className="text-xs uppercase tracking-[0.16em] text-primary">
                Active session
              </p>
              <h2 className="mt-1 font-semibold">{activeRoom.name}</h2>
              <p className="text-sm text-muted-foreground">
                {activeRoom.roomCode} · {activeRoom.participants.length}{" "}
                participants
              </p>
            </div>
            <Button onClick={onOpenRoom}>Open room</Button>
          </div>
        </Panel>
      )}

      <div className="grid gap-4 md:grid-cols-[1.4fr_.6fr]">
        <Panel>
          <PanelHeader
            title="How Projector works"
            description="Local only. No cloud video streaming."
          />
          <div className="grid gap-3 px-5 pb-5 sm:grid-cols-3">
            {[
              ["01", "Create", "Choose a movie and start a private LAN room."],
              ["02", "Invite", "Share the QR code or room code with guests."],
              [
                "03",
                "Watch",
                "Host controls stay synchronized with every device.",
              ],
            ].map(([number, title, copy]) => (
              <div
                key={number}
                className="rounded-2xl border border-border/70 bg-background/35 p-4"
              >
                <span className="text-xs font-semibold text-primary">
                  {number}
                </span>
                <h3 className="mt-2 font-semibold">{title}</h3>
                <p className="mt-1 text-sm leading-5 text-muted-foreground">
                  {copy}
                </p>
              </div>
            ))}
          </div>
        </Panel>
        <Panel>
          <PanelHeader
            title="Device status"
            description={address ? `LAN address ${address}` : "Not connected"}
          />
          <div className="px-5 pb-5">
            <div className="flex items-center gap-3 rounded-2xl bg-primary/8 px-4 py-3">
              <span
                className={`size-2.5 rounded-full ${address ? "bg-emerald-400" : "bg-amber-400"}`}
              />
              <div>
                <p className="text-sm font-medium">
                  {address ? "LAN available" : "Offline"}
                </p>
                <p className="text-xs text-muted-foreground">
                  {address ?? "Wi-Fi or hotspot required"}
                </p>
              </div>
            </div>
            {recentRooms.length > 0 && (
              <div className="mt-4 space-y-2">
                <p className="text-xs uppercase tracking-[0.14em] text-muted-foreground">
                  Recently joined
                </p>
                {recentRooms.slice(0, 3).map((item) => (
                  <div
                    key={item.roomId}
                    className="flex items-center justify-between rounded-xl border border-border/60 px-3 py-2"
                  >
                    <span className="truncate text-sm">{item.name}</span>
                    <span className="font-mono text-xs text-primary">
                      {item.roomCode}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Panel>
      </div>
    </div>
  );
}

function CreateRoomView({
  onCancel,
  onCreated,
}: {
  onCancel: () => void;
  onCreated: (room: ProjectorRoom) => void;
}) {
  const [name, setName] = useState("Friday Movie Night");
  const [selectedId, setSelectedId] = useState("");
  const [streamingMode, setStreamingMode] = useState<StreamingMode>("host");
  const [permissions, setPermissions] = useState<PlaybackPermissions>("host");
  const [visibility, setVisibility] = useState<RoomVisibility>("lan");
  const [maxParticipants, setMaxParticipants] = useState(6);
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [deviceVideos, setDeviceVideos] = useState<DeviceMediaItem[]>([]);
  const [permissionGranted, setPermissionGranted] = useState(false);
  const [permissionChecked, setPermissionChecked] = useState(false);
  const [loadingVideos, setLoadingVideos] = useState(false);
  const [hasMoreVideos, setHasMoreVideos] = useState(false);
  const [nextVideoOffset, setNextVideoOffset] = useState(0);
  const [videoQuery, setVideoQuery] = useState("");
  const videos = useMemo(
    () =>
      deviceVideos.filter(
        (item): item is DeviceMediaItem & { kind: "video" } =>
          item.kind === "video",
      ),
    [deviceVideos],
  );
  const visibleVideos = useMemo(
    () =>
      videos.filter((item) =>
        `${item.title} ${item.filename} ${item.relativePath}`
          .toLowerCase()
          .includes(videoQuery.trim().toLowerCase()),
      ),
    [videoQuery, videos],
  );
  const selected = videos.find((item) => item.id === selectedId) ?? null;

  useEffect(() => {
    let active = true;
    void checkDeviceMediaAccess()
      .then(async (access) => {
        if (!active) return;
        setPermissionChecked(true);
        if (!access.videoGranted) return;
        setPermissionGranted(true);
        setLoadingVideos(true);
        const page = await listDeviceMedia({
          kind: "video",
          offset: 0,
          limit: 30,
        });
        if (!active) return;
        setDeviceVideos(page.items);
        if (page.items.length) {
          setSelectedId((current) => current || page.items[0].id);
        }
        setNextVideoOffset(page.nextOffset);
        setHasMoreVideos(page.hasMore);
      })
      .catch((caught) => {
        if (active) {
          setPermissionChecked(true);
          setError(
            caught instanceof Error
              ? caught.message
              : "Could not read videos from this device.",
          );
        }
      })
      .finally(() => {
        if (active) setLoadingVideos(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const requestVideoAccess = async () => {
    setError("");
    setLoadingVideos(true);
    try {
      const access = await requestDeviceMediaAccess();
      if (!access.videoGranted) {
        setPermissionGranted(false);
        setError(
          "Allow MediaDock access to videos to choose a movie from this device.",
        );
        return;
      }
      setPermissionGranted(true);
      const page = await listDeviceMedia({
        kind: "video",
        offset: 0,
        limit: 30,
      });
      setDeviceVideos(page.items);
      if (page.items.length) {
        setSelectedId((current) => current || page.items[0].id);
      }
      setNextVideoOffset(page.nextOffset);
      setHasMoreVideos(page.hasMore);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not read videos from this device.",
      );
    } finally {
      setLoadingVideos(false);
    }
  };

  const loadMoreVideos = async () => {
    if (loadingVideos || !hasMoreVideos) return;
    setLoadingVideos(true);
    try {
      const page = await listDeviceMedia({
        kind: "video",
        offset: nextVideoOffset,
        limit: 30,
      });
      setDeviceVideos((current) => [...current, ...page.items]);
      setNextVideoOffset(page.nextOffset);
      setHasMoreVideos(page.hasMore);
    } catch (caught) {
      setError(
        caught instanceof Error
          ? caught.message
          : "Could not load more device videos.",
      );
    } finally {
      setLoadingVideos(false);
    }
  };

  const create = async () => {
    if (!selected) {
      setError("Choose a movie from this device.");
      return;
    }
    setCreating(true);
    setError("");
    try {
      const room = await createProjectorRoom(
        name.trim() || "MediaDock Projector",
        selected,
        {
          name: name.trim() || "MediaDock Projector",
          streamingMode,
          maxParticipants,
          playbackPermissions: permissions,
          password,
          visibility,
        },
      );
      onCreated(room);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not create the room.",
      );
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[1fr_380px]">
      <Panel>
        <PanelHeader
          title="Create a room"
          description="Configure the session and select a movie."
          action={
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={onCancel}
              aria-label="Close"
            >
              <X />
            </Button>
          }
        />
        <div className="space-y-5 px-5 pb-5">
          <label className="block">
            <span className="mb-2 block text-sm font-medium">Room name</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              className="h-11 w-full rounded-xl border border-border bg-background px-3 text-sm"
            />
          </label>
          <div>
            <div className="mb-2 flex items-center justify-between gap-3">
              <span className="text-sm font-medium">
                Choose a video from this device
              </span>
              {permissionGranted && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => void requestVideoAccess()}
                  disabled={loadingVideos}
                >
                  <HardDrive />
                  Refresh
                </Button>
              )}
            </div>
            {loadingVideos || !permissionChecked ? (
              <div className="h-24 animate-pulse rounded-2xl border border-border bg-muted/30" />
            ) : !permissionGranted ? (
              <div className="rounded-2xl border border-dashed border-border px-4 py-8 text-center">
                <HardDrive className="mx-auto size-7 text-primary" />
                <p className="mt-2 text-sm font-medium">
                  Allow access to videos on your phone
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  MediaDock will show the videos you can already see in Device
                  Media.
                </p>
                <Button
                  type="button"
                  onClick={() => void requestVideoAccess()}
                  className="mt-4"
                >
                  Allow video access
                </Button>
              </div>
            ) : videos.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                No videos were found in your phone’s video library. Check that
                the video appears in Device Media and that MediaDock has video
                access.
              </div>
            ) : (
              <div className="space-y-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
                  <input
                    value={videoQuery}
                    onChange={(event) => setVideoQuery(event.target.value)}
                    placeholder="Search videos on this device"
                    className="h-10 w-full rounded-xl border border-border bg-background pl-9 pr-3 text-sm"
                  />
                </div>
                <div className="max-h-64 space-y-2 overflow-y-auto pr-1">
                  {visibleVideos.map((item) => (
                    <button
                      type="button"
                      key={item.id}
                      onClick={() => setSelectedId(item.id)}
                      className={`flex w-full items-center gap-3 rounded-2xl border p-2 text-left transition ${selectedId === item.id ? "border-primary bg-primary/8" : "border-border bg-background/40"}`}
                    >
                      <img
                        src={item.thumbnailUrl}
                        alt=""
                        className="h-14 w-24 rounded-xl object-cover"
                      />
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">
                          {item.title}
                        </p>
                        <p className="mt-1 text-xs text-muted-foreground">
                          {formatBytes(item.sizeBytes)} ·{" "}
                          {formatDuration(item.durationSec)}
                        </p>
                      </div>
                    </button>
                  ))}
                  {visibleVideos.length === 0 && (
                    <p className="px-3 py-5 text-center text-sm text-muted-foreground">
                      No device videos match your search.
                    </p>
                  )}
                </div>
                {hasMoreVideos && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => void loadMoreVideos()}
                    disabled={loadingVideos}
                    className="w-full"
                  >
                    {loadingVideos ? (
                      <RefreshCw className="animate-spin" />
                    ) : null}
                    Load more videos
                  </Button>
                )}
              </div>
            )}
          </div>
          {error && (
            <p
              role="alert"
              className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {error}
            </p>
          )}
        </div>
      </Panel>
      <Panel>
        <PanelHeader title="Room settings" description="Playback and access." />
        <div className="space-y-4 px-5 pb-5">
          <label className="block">
            <span className="mb-2 block text-xs font-medium text-muted-foreground">
              Streaming mode
            </span>
            <select
              value={streamingMode}
              onChange={(event) =>
                setStreamingMode(event.target.value as StreamingMode)
              }
              className="h-11 w-full rounded-xl border border-border bg-background px-3 text-sm"
            >
              <option value="host">Host streaming</option>
              <option value="local">Local copy playback</option>
              <option value="auto">Automatic source selection</option>
            </select>
          </label>
          <label className="block">
            <span className="mb-2 block text-xs font-medium text-muted-foreground">
              Playback permissions
            </span>
            <select
              value={permissions}
              onChange={(event) =>
                setPermissions(event.target.value as PlaybackPermissions)
              }
              className="h-11 w-full rounded-xl border border-border bg-background px-3 text-sm"
            >
              <option value="host">Host control only</option>
              <option value="participants">Participants can control</option>
              <option value="approval">Host approval required</option>
            </select>
          </label>
          <label className="block">
            <span className="mb-2 block text-xs font-medium text-muted-foreground">
              Visibility
            </span>
            <select
              value={visibility}
              onChange={(event) =>
                setVisibility(event.target.value as RoomVisibility)
              }
              className="h-11 w-full rounded-xl border border-border bg-background px-3 text-sm"
            >
              <option value="lan">Visible on LAN</option>
              <option value="private">Private room</option>
            </select>
          </label>
          <label className="block">
            <span className="mb-2 block text-xs font-medium text-muted-foreground">
              Maximum participants
            </span>
            <select
              value={maxParticipants}
              onChange={(event) =>
                setMaxParticipants(Number(event.target.value))
              }
              className="h-11 w-full rounded-xl border border-border bg-background px-3 text-sm"
            >
              {[2, 4, 6, 8, 10, 12].map((count) => (
                <option key={count} value={count}>
                  {count}
                </option>
              ))}
            </select>
          </label>
          <label className="block">
            <span className="mb-2 block text-xs font-medium text-muted-foreground">
              Optional room password
            </span>
            <div className="relative">
              <Lock className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <input
                type="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                placeholder="Leave blank for no password"
                className="h-11 w-full rounded-xl border border-border bg-background pr-3 pl-9 text-sm"
              />
            </div>
          </label>
          <Button
            onClick={() => void create()}
            disabled={creating || !selected}
            className="h-12 w-full rounded-xl"
          >
            {creating ? (
              <RefreshCw className="animate-spin" />
            ) : (
              <MonitorPlay />
            )}
            {creating ? "Starting room…" : "Create room"}
          </Button>
        </div>
      </Panel>
    </div>
  );
}

function JoinRoomView({
  onCancel,
  onJoined,
}: {
  onCancel: () => void;
  onJoined: (room: ProjectorRoom) => void;
}) {
  const [address, setAddress] = useState("");
  const [port, setPort] = useState("4876");
  const [roomCode, setRoomCode] = useState("");
  const [password, setPassword] = useState("");
  const [token, setToken] = useState("");
  const [roomId, setRoomId] = useState("");
  const [error, setError] = useState("");
  const [joining, setJoining] = useState(false);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [discovered, setDiscovered] = useState<
    Array<{ roomId: string; roomCode: string; address: string; port: number }>
  >([]);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopCamera = () => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    setCameraOpen(false);
  };

  useEffect(() => () => stopCamera(), []);

  useEffect(() => {
    let timer: number | null = null;
    void MediaDockProjector.startDiscovery({})
      .then(() => {
        timer = window.setInterval(() => {
          void MediaDockProjector.getDiscoveredRooms()
            .then((result) => setDiscovered(result.rooms))
            .catch((reason: unknown) =>
              setError(
                reason instanceof Error
                  ? reason.message
                  : "Nearby rooms could not be refreshed.",
              ),
            );
        }, 1500);
      })
      .catch((reason: unknown) =>
        setError(
          reason instanceof Error
            ? reason.message
            : "LAN room discovery could not start.",
        ),
      );
    return () => {
      if (timer !== null) window.clearInterval(timer);
      void MediaDockProjector.stopDiscovery();
    };
  }, []);

  const openCamera = async () => {
    setError("");
    if (!navigator.mediaDevices?.getUserMedia) {
      setError(
        "Camera QR scanning is unavailable. Enter the room code manually.",
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOpen(true);
      requestAnimationFrame(() => {
        if (!videoRef.current) return;
        videoRef.current.srcObject = stream;
        void videoRef.current.play();
      });
    } catch {
      setError("Camera permission is required to scan a Projector QR code.");
    }
  };

  useEffect(() => {
    if (!cameraOpen) return;
    let frame = 0;
    const scan = () => {
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (video && canvas && video.readyState === video.HAVE_ENOUGH_DATA) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        const context = canvas.getContext("2d");
        if (context) {
          context.drawImage(video, 0, 0, canvas.width, canvas.height);
          const image = context.getImageData(0, 0, canvas.width, canvas.height);
          const decoded = jsQR(image.data, image.width, image.height);
          if (decoded?.data) {
            try {
              const payload = JSON.parse(decoded.data);
              if (payload.protocol !== "mediadock-projector") throw new Error();
              setAddress(payload.hostAddress);
              setPort(String(payload.port));
              setRoomCode(payload.roomCode);
              setToken(payload.token);
              setRoomId(payload.roomId);
              stopCamera();
              return;
            } catch {
              setError("That QR code is not a MediaDock Projector room.");
            }
          }
        }
      }
      frame = requestAnimationFrame(scan);
    };
    frame = requestAnimationFrame(scan);
    return () => cancelAnimationFrame(frame);
  }, [cameraOpen]);

  const join = async () => {
    setJoining(true);
    setError("");
    try {
      const cleanAddress = address.trim();
      if (!cleanAddress || !roomCode.trim()) {
        throw new Error("Enter the host IP address and room code.");
      }
      const portNumber = Number(port);
      if (!Number.isInteger(portNumber) || portNumber < 1024 || portNumber > 65535) {
        throw new Error("Enter a valid projector port.");
      }
      const info = await MediaDockProjector.getRoomInfo({
        address: cleanAddress,
        port: portNumber,
        roomCode: roomCode.trim().toUpperCase(),
      });
      if (info.protocol !== "mediadock-projector")
        throw new Error("Incompatible Projector protocol.");
      if (info.roomCode !== roomCode.trim().toUpperCase())
        throw new Error("The room code is invalid.");
      const effectiveToken = token.trim() || String(info.joinToken ?? "");
      if (!effectiveToken)
        throw new Error(
          "A connection token is required. Scan the host QR code or enter one from its room screen.",
        );
      const joined: ProjectorRoom = {
        roomId: roomId || info.roomId,
        roomCode: roomCode.trim().toUpperCase(),
        name: `Projector room ${roomCode.trim().toUpperCase()}`,
        hostAddress: cleanAddress,
        port: Number(port),
        token: effectiveToken,
        passwordProtected: Boolean(info.authRequired),
        settings: {
          name: "Joined room",
          streamingMode: "auto",
          maxParticipants: 12,
          playbackPermissions: "host",
          password,
          visibility: "lan",
        },
        media: {
          mediaId: info.mediaId,
          libraryItem: {
            id: info.mediaId,
            kind: "video",
            filename: "Shared movie",
            title: "Shared movie",
            creator: "Projector host",
            thumbnailUrl: "",
            durationSec: 0,
            sizeBytes: 0,
            filePath: "",
          },
        },
        participants: [
          {
            id: "guest",
            name: "Guest",
            deviceName: "This device",
            role: "participant",
            status: "connected",
            source: "waiting",
            matchStatus: "pending",
            position: 0,
            latencyMs: 0,
            syncStatus: "synchronizing",
          },
        ],
        createdAt: Date.now(),
      };
      onJoined(joined);
    } catch (caught) {
      setError(
        caught instanceof Error ? caught.message : "Could not join the room.",
      );
    } finally {
      setJoining(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-[760px]">
      <Panel>
        <PanelHeader
          title="Join a room"
          description="Scan the host QR code or enter the LAN address and room code."
          action={
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={onCancel}
              aria-label="Close"
            >
              <X />
            </Button>
          }
        />
        <div className="grid gap-5 px-5 pb-5 md:grid-cols-[1fr_220px]">
          <div className="space-y-4">
            <label className="block">
              <span className="mb-2 block text-sm font-medium">Room code</span>
              <input
                value={roomCode}
                onChange={(event) =>
                  setRoomCode(
                    event.target.value
                      .toUpperCase()
                      .replace(/[^A-Z0-9]/g, "")
                      .slice(0, 6),
                  )
                }
                placeholder="ABC123"
                className="h-12 w-full rounded-xl border border-border bg-background px-4 font-mono text-lg uppercase tracking-[0.18em]"
              />
            </label>
            <label className="block">
              <span className="mb-2 block text-sm font-medium">
                Host local IP address
              </span>
              <input
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                inputMode="decimal"
                placeholder="192.168.1.25"
                className="h-11 w-full rounded-xl border border-border bg-background px-3 text-sm"
              />
            </label>
            <div className="grid grid-cols-[1fr_120px] gap-3">
              <label className="block">
                <span className="mb-2 block text-sm font-medium">Port</span>
                <input
                  value={port}
                  onChange={(event) =>
                    setPort(event.target.value.replace(/\D/g, ""))
                  }
                  inputMode="numeric"
                  className="h-11 w-full rounded-xl border border-border bg-background px-3 text-sm"
                />
              </label>
              <label className="block">
                <span className="mb-2 block text-sm font-medium">Password</span>
                <input
                  type="password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  className="h-11 w-full rounded-xl border border-border bg-background px-3 text-sm"
                />
              </label>
            </div>
            <label className="block">
              <span className="mb-2 block text-sm font-medium">
                Connection token
              </span>
              <input
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="Provided by the host QR code"
                className="h-11 w-full rounded-xl border border-border bg-background px-3 font-mono text-xs"
              />
            </label>
            {error && (
              <p
                role="alert"
                className="rounded-xl border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                {error}
              </p>
            )}
            <Button
              onClick={() => void join()}
              disabled={joining}
              className="h-12 w-full"
            >
              {joining ? <RefreshCw className="animate-spin" /> : <Link2 />}
              {joining ? "Joining…" : "Join room"}
            </Button>
          </div>
          <div>
            <div className="relative aspect-square overflow-hidden rounded-2xl border border-border bg-black">
              {cameraOpen ? (
                <video
                  ref={videoRef}
                  muted
                  playsInline
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="grid h-full place-items-center text-center">
                  <div className="px-4">
                    <QrCode className="mx-auto size-10 text-primary" />
                    <p className="mt-3 text-sm font-medium">Scan host QR</p>
                  </div>
                </div>
              )}
              <canvas ref={canvasRef} className="hidden" />
              {cameraOpen && (
                <div
                  className="pointer-events-none absolute inset-[12%] rounded-2xl border border-primary/70 shadow-[0_0_0_999px_rgb(0_0_0/0.18)]"
                  aria-hidden="true"
                >
                  <span className="qr-scan-line absolute inset-x-1 top-0 h-0.5 bg-primary shadow-[0_0_12px_3px_rgb(45_212_191/0.65)]" />
                  <span className="absolute -left-px -top-px size-7 rounded-tl-xl border-t-[3px] border-l-[3px] border-primary" />
                  <span className="absolute -right-px -top-px size-7 rounded-tr-xl border-t-[3px] border-r-[3px] border-primary" />
                  <span className="absolute -bottom-px -left-px size-7 rounded-bl-xl border-b-[3px] border-l-[3px] border-primary" />
                  <span className="absolute -right-px -bottom-px size-7 rounded-br-xl border-r-[3px] border-b-[3px] border-primary" />
                </div>
              )}
            </div>
            {cameraOpen && (
              <p className="mt-2 text-center text-xs text-muted-foreground" role="status">
                Scanning for a MediaDock room QR code…
              </p>
            )}
            <Button
              variant="outline"
              onClick={cameraOpen ? stopCamera : () => void openCamera()}
              className="mt-3 w-full"
            >
              <Camera />
              {cameraOpen ? "Stop camera" : "Open camera"}
            </Button>
            {discovered.length > 0 && (
              <div className="mt-4 space-y-2">
                <p className="text-xs uppercase tracking-[0.14em] text-muted-foreground">
                  LAN rooms
                </p>
                {discovered.map((item) => (
                  <button
                    type="button"
                    key={item.roomId}
                    onClick={() => {
                      setAddress(item.address);
                      setPort(String(item.port));
                      setRoomCode(item.roomCode);
                      setRoomId(item.roomId);
                    }}
                    className="w-full rounded-xl border border-border px-3 py-2 text-left transition hover:border-primary"
                  >
                    <span className="block text-sm font-medium">
                      {item.roomCode}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {item.address}:{item.port}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      </Panel>
    </div>
  );
}

function RoomView({
  room,
  qrUrl,
  onLeave,
}: {
  room: ProjectorRoom;
  qrUrl: string;
  onLeave: () => void;
}) {
  const [connectionStatus, setConnectionStatus] = useState<
    "connected" | "reconnecting" | "disconnected"
  >("connected");
  const [syncStatus, setSyncStatus] = useState<
    | "SYNCED"
    | "SYNCHRONIZING"
    | "BUFFERING"
    | "RECONNECTING"
    | "CONNECTION LOST"
  >("SYNCED");
  const [state, setState] = useState<PlaybackState>({
    position: 0,
    playing: false,
    playbackRate: 1,
    serverTimestamp: 0,
  });
  const connectionRef = useRef<ProjectorConnection | null>(null);

  useEffect(() => {
    if (room.participants[0]?.role !== "host") {
      const connection = new ProjectorConnection(
        room,
        room.hostAddress,
        (event) => {
          if (event.type === "PLAYBACK_STATE") {
            setState({
              position: event.position ?? 0,
              playing: event.playing ?? false,
              playbackRate: event.playbackRate ?? 1,
              serverTimestamp: event.serverTimestamp ?? Date.now(),
            });
            setSyncStatus("SYNCED");
          } else if (event.type === "ROOM_CLOSED") {
            setConnectionStatus("disconnected");
            setSyncStatus("CONNECTION LOST");
          }
        },
        (status) => {
          setConnectionStatus(status);
          setSyncStatus(
            status === "connected"
              ? "SYNCED"
              : status === "reconnecting"
                ? "RECONNECTING"
                : "CONNECTION LOST",
          );
        },
      );
      connectionRef.current = connection;
      connection.connect();
      return () => connection.disconnect();
    }
  }, [room]);

  const broadcastHostState = (
    next: PlaybackState,
    type: "PLAY" | "PAUSE" | "SEEK" | "RESUME",
  ) => {
    setState(next);
    void MediaDockProjector.broadcastEvent({
      event: createProjectorEvent(
        {
          type,
          senderId: "host",
          roomId: room.roomId,
          token: room.token,
          position: next.position,
          playing: next.playing,
          playbackRate: next.playbackRate,
          serverTimestamp: next.serverTimestamp,
        },
        Date.now(),
      ),
    }).catch(() => setSyncStatus("CONNECTION LOST"));
  };

  const streamUrl = `http://${room.hostAddress}:${room.port}/projector/media/${encodeURIComponent(room.media.mediaId)}?${new URLSearchParams(
    {
      token: room.token,
      ...(room.settings.password ? { password: room.settings.password } : {}),
    },
  )}`;
  const isHost = room.participants[0]?.role === "host";

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-2">
            <Badge
              variant="outline"
              className="border-primary/30 bg-primary/10 text-primary"
            >
              <Radio className="mr-1.5 size-3" />
              {isHost ? "Host room" : "Connected"}
            </Badge>
            <Badge variant="outline">{syncStatus}</Badge>
          </div>
          <h1 className="mt-3 font-display text-2xl font-semibold">
            {room.name}
          </h1>
          <p className="text-sm text-muted-foreground">
            {room.participants.length} participant · Room {room.roomCode}
          </p>
        </div>
        <Button variant="outline" onClick={onLeave} className="gap-2">
          <X /> Exit room
        </Button>
      </div>

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1fr)_320px]">
        <Panel className="overflow-hidden">
          <MediaPlayer
            source={{
              url: streamUrl,
              title: room.media.libraryItem.title,
              element: "video",
              isHls: false,
              playbackId: room.media.mediaId,
            }}
            onClosePlayer={onLeave}
          />
        </Panel>
        <div className="space-y-5">
          <Panel>
            <PanelHeader
              title="Room connection"
              description={
                connectionStatus === "connected"
                  ? "Local transport active"
                  : connectionStatus
              }
            />
            <div className="space-y-3 px-5 pb-5">
              {qrUrl && (
                <div className="grid place-items-center rounded-2xl bg-[#dffdf8] p-3">
                  <img
                    src={qrUrl}
                    alt="Projector room QR code"
                    className="size-48"
                  />
                </div>
              )}
              <div className="flex items-center justify-between rounded-xl border border-border px-3 py-2">
                <span className="text-sm text-muted-foreground">Room code</span>
                <button
                  type="button"
                  onClick={() =>
                    void navigator.clipboard?.writeText(room.roomCode)
                  }
                  className="flex items-center gap-2 font-mono font-semibold text-primary"
                >
                  {room.roomCode}
                  <Copy className="size-3.5" />
                </button>
              </div>
              <div className="flex items-center justify-between rounded-xl border border-border px-3 py-2 text-xs">
                <span className="text-muted-foreground">LAN endpoint</span>
                <span className="font-mono">
                  {room.hostAddress}:{room.port}
                </span>
              </div>
            </div>
          </Panel>
          <Panel>
            <PanelHeader
              title="Playback control"
              description={
                isHost ? "Host is authoritative" : "Host control only"
              }
            />
            <div className="grid grid-cols-2 gap-2 px-5 pb-5">
              {isHost && (
                <>
                  <Button
                    variant="outline"
                    onClick={() =>
                      broadcastHostState(
                        {
                          ...state,
                          playing: true,
                          serverTimestamp: Date.now(),
                        },
                        "PLAY",
                      )
                    }
                  >
                    <Play /> Play
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() =>
                      broadcastHostState(
                        {
                          ...state,
                          playing: false,
                          serverTimestamp: Date.now(),
                        },
                        "PAUSE",
                      )
                    }
                  >
                    <Pause /> Pause
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() =>
                      broadcastHostState(
                        {
                          ...state,
                          position: Math.max(0, state.position - 10),
                          serverTimestamp: Date.now(),
                        },
                        "SEEK",
                      )
                    }
                    className="col-span-2"
                  >
                    -10 seconds
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() =>
                      broadcastHostState(
                        {
                          ...state,
                          position: state.position + 10,
                          serverTimestamp: Date.now(),
                        },
                        "SEEK",
                      )
                    }
                    className="col-span-2"
                  >
                    +10 seconds
                  </Button>
                </>
              )}
            </div>
          </Panel>
          <Panel>
            <PanelHeader
              title="Participants"
              description={`${room.participants.length} connected`}
            />
            <div className="space-y-2 px-5 pb-5">
              {room.participants.map((participant) => (
                <div
                  key={participant.id}
                  className="flex items-center justify-between rounded-xl border border-border/70 px-3 py-2"
                >
                  <div>
                    <p className="text-sm font-medium">{participant.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {participant.role} · {participant.source}
                    </p>
                  </div>
                  <span className="size-2 rounded-full bg-emerald-400" />
                </div>
              ))}
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
