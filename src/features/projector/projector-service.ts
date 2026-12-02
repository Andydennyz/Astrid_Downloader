import { Capacitor } from "@capacitor/core";
import { MediaDockProjector } from "./native-projector.ts";
import {
  createProjectorEvent,
  isProjectorEvent,
  type ProjectorEvent,
} from "./protocol.ts";
import type {
  PlaybackState,
  ProjectorMedia,
  ProjectorRoom,
  RoomSettings,
} from "./types.ts";

function secureRandomHex(bytes = 24): string {
  const values = new Uint8Array(bytes);
  crypto.getRandomValues(values);
  return Array.from(values, (value) =>
    value.toString(16).padStart(2, "0"),
  ).join("");
}

export function createRoomCode(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const values = new Uint32Array(6);
  crypto.getRandomValues(values);
  return Array.from(values, (value) => alphabet[value % alphabet.length]).join(
    "",
  );
}

export async function createProjectorRoom(
  name: string,
  item: ProjectorMedia["libraryItem"],
  settings: RoomSettings,
): Promise<ProjectorRoom> {
  if (Capacitor.getPlatform() !== "android") {
    throw new Error("Projector requires the MediaDock Android app.");
  }
  const network = await MediaDockProjector.getNetworkStatus();
  if (!network.reachable || !network.address) {
    throw new Error(
      "Connect to Wi-Fi or enable a mobile hotspot before creating a room.",
    );
  }
  const roomId = `room_${secureRandomHex(18)}`;
  const roomCode = createRoomCode();
  const token = secureRandomHex(32);
  const mediaId = item.filePath?.match(/^(video|audio):\d+$/)
    ? item.filePath
    : item.id.match(/^(video|audio):\d+$/)
      ? item.id
      : `video:${item.id}`;

  const started = await MediaDockProjector.startServer({
    roomId,
    roomCode,
    token,
    password: settings.password || undefined,
    mediaId,
    port: 4876,
  });
  return {
    roomId,
    roomCode,
    name,
    hostAddress: started.address ?? network.address,
    port: started.port,
    token,
    passwordProtected: Boolean(settings.password),
    settings,
    media: { libraryItem: item, mediaId },
    participants: [
      {
        id: "host",
        name: "Host",
        deviceName: network.deviceName,
        role: "host",
        status: "connected",
        source: settings.streamingMode === "local" ? "local" : "host-stream",
        matchStatus: "exact",
        position: 0,
        latencyMs: 0,
        syncStatus: "synced",
      },
    ],
    createdAt: Date.now(),
  };
}

export async function closeProjectorRoom(room: ProjectorRoom) {
  await MediaDockProjector.broadcastEvent({
    event: createProjectorEvent(
      {
        type: "ROOM_CLOSED",
        senderId: "host",
        roomId: room.roomId,
        token: room.token,
        message: "The host closed the room.",
      },
      999999,
    ),
  });
  await MediaDockProjector.stopServer();
}

export class ProjectorConnection {
  private socket: WebSocket | null = null;
  private sequence = 0;
  private lastSequence = 0;
  private heartbeat: number | null = null;
  private reconnectTimer: number | null = null;
  private reconnectAttempts = 0;
  private closed = false;

  constructor(
    private readonly room: ProjectorRoom,
    private readonly address: string,
    private readonly onEvent: (event: ProjectorEvent) => void,
    private readonly onStatus: (
      status: "connected" | "reconnecting" | "disconnected",
    ) => void,
  ) {}

  connect() {
    if (
      this.closed ||
      this.socket?.readyState === WebSocket.OPEN ||
      this.socket?.readyState === WebSocket.CONNECTING
    ) {
      return;
    }
    this.onStatus(this.reconnectAttempts ? "reconnecting" : "connected");
    const socket = new WebSocket(
      `ws://${this.address}:${this.room.port}/projector/ws?token=${encodeURIComponent(this.room.token)}&roomId=${encodeURIComponent(this.room.roomId)}`,
    );
    this.socket = socket;
    socket.onopen = () => {
      if (this.socket !== socket || this.closed) return;
      this.reconnectAttempts = 0;
      this.onStatus("connected");
      this.send("SYNC_REQUEST");
      this.heartbeat = window.setInterval(() => this.send("HEARTBEAT"), 5000);
    };
    socket.onmessage = (message) => {
      if (this.socket !== socket || this.closed) return;
      try {
        const event: unknown = JSON.parse(message.data);
        if (
          event &&
          typeof event === "object" &&
          "type" in event &&
          event.type === "ERROR"
        ) {
          this.onStatus("disconnected");
          this.disconnect();
          return;
        }
        if (!isProjectorEvent(event) || event.roomId !== this.room.roomId)
          return;
        if (event.sequence <= this.lastSequence) return;
        this.lastSequence = event.sequence;
        this.onEvent(event);
      } catch {
        // Ignore malformed transport frames; native server rejects and reports ERROR.
      }
    };
    socket.onclose = () => {
      if (this.socket === socket && !this.closed) this.handleDisconnect();
    };
  }

  private handleDisconnect() {
    this.socket = null;
    if (this.heartbeat !== null) window.clearInterval(this.heartbeat);
    this.heartbeat = null;
    this.onStatus("reconnecting");
    if (this.reconnectAttempts >= 8) {
      this.onStatus("disconnected");
      return;
    }
    const delay = Math.min(5000, 500 * 2 ** this.reconnectAttempts);
    this.reconnectAttempts++;
    this.reconnectTimer = window.setTimeout(() => this.connect(), delay);
  }

  send(type: ProjectorEvent["type"], extra: Partial<ProjectorEvent> = {}) {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return false;
    const event = createProjectorEvent(
      {
        type,
        senderId: "participant",
        roomId: this.room.roomId,
        token: this.room.token,
        password: this.room.settings.password || undefined,
        ...extra,
      },
      ++this.sequence,
    );
    this.socket.send(JSON.stringify(event));
    return true;
  }

  sendPlayback(state: PlaybackState) {
    return this.send("PLAYBACK_STATE", {
      position: state.position,
      playing: state.playing,
      playbackRate: state.playbackRate,
      serverTimestamp: state.serverTimestamp,
    });
  }

  disconnect() {
    this.closed = true;
    if (this.reconnectTimer !== null) window.clearTimeout(this.reconnectTimer);
    if (this.heartbeat !== null) window.clearInterval(this.heartbeat);
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }
}
