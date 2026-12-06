export const PROJECTOR_PROTOCOL_VERSION = 1;

export type ProjectorEventType =
  | "ROOM_CREATED"
  | "ROOM_JOINED"
  | "ROOM_LEFT"
  | "PARTICIPANT_CONNECTED"
  | "PARTICIPANT_DISCONNECTED"
  | "PLAY"
  | "PAUSE"
  | "RESUME"
  | "SEEK"
  | "PLAYBACK_STATE"
  | "SYNC_REQUEST"
  | "SYNC_RESPONSE"
  | "MEDIA_CHANGED"
  | "MEDIA_MISMATCH"
  | "HOST_DISCONNECTED"
  | "ROOM_CLOSED"
  | "HEARTBEAT"
  | "ERROR";

export type ProjectorEvent = {
  type: ProjectorEventType;
  protocolVersion: 1;
  eventId: string;
  timestamp: number;
  sequence: number;
  senderId: string;
  roomId: string;
  token?: string;
  position?: number;
  playing?: boolean;
  playbackRate?: number;
  serverTimestamp?: number;
  mediaId?: string;
  participantId?: string;
  code?: string;
  message?: string;
  password?: string;
};

function createEventId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();

  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0"));
  return `${hex.slice(0, 4).join("")}-${hex.slice(4, 6).join("")}-${hex.slice(6, 8).join("")}-${hex.slice(8, 10).join("")}-${hex.slice(10).join("")}`;
}

export function createProjectorEvent(
  input: Omit<ProjectorEvent, "protocolVersion" | "eventId" | "timestamp" | "sequence">,
  sequence: number,
): ProjectorEvent {
  return {
    ...input,
    protocolVersion: PROJECTOR_PROTOCOL_VERSION,
    eventId: createEventId(),
    timestamp: Date.now(),
    sequence,
  };
}

export function isProjectorEvent(value: unknown): value is ProjectorEvent {
  if (!value || typeof value !== "object") return false;
  const event = value as Partial<ProjectorEvent>;
  return (
    typeof event.type === "string" &&
    event.protocolVersion === PROJECTOR_PROTOCOL_VERSION &&
    typeof event.eventId === "string" &&
    typeof event.timestamp === "number" &&
    typeof event.sequence === "number" &&
    typeof event.roomId === "string"
  );
}
