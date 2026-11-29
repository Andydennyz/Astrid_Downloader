export type StreamingMode = "host" | "local" | "auto";
export type PlaybackPermissions = "host" | "participants" | "approval";
export type RoomVisibility = "lan" | "private";
export type MatchStatus =
  "exact" | "probable" | "none" | "pending" | "unsupported";
export type SourceStatus = "local" | "host-stream" | "waiting" | "unsupported";

export type ProjectorMedia = {
  libraryItem: {
    id: string;
    kind: "video";
    filename: string;
    title: string;
    creator: string;
    thumbnailUrl: string;
    durationSec: number;
    sizeBytes: number;
    filePath?: string;
  };
  mediaId: string;
};

export type RoomSettings = {
  name: string;
  streamingMode: StreamingMode;
  maxParticipants: number;
  playbackPermissions: PlaybackPermissions;
  password: string;
  visibility: RoomVisibility;
};

export type ProjectorParticipant = {
  id: string;
  name: string;
  deviceName: string;
  role: "host" | "participant";
  status: "connected" | "reconnecting" | "disconnected";
  source: SourceStatus;
  matchStatus: MatchStatus;
  position: number;
  latencyMs: number;
  syncStatus: "synced" | "synchronizing" | "buffering";
};

export type ProjectorRoom = {
  roomId: string;
  roomCode: string;
  name: string;
  hostAddress: string;
  port: number;
  token: string;
  passwordProtected: boolean;
  settings: RoomSettings;
  media: ProjectorMedia;
  participants: ProjectorParticipant[];
  createdAt: number;
};

export type PlaybackState = {
  position: number;
  playing: boolean;
  playbackRate: number;
  serverTimestamp: number;
};
