import { registerPlugin } from "@capacitor/core";

type MediaDockProjectorPlugin = {
  getNetworkStatus(): Promise<{
    reachable: boolean;
    address: string | null;
    deviceName: string;
  }>;
  startServer(options: {
    roomId: string;
    roomCode: string;
    token: string;
    password?: string;
    mediaId: string;
    port: number;
  }): Promise<{ port: number; address: string | null; roomId: string }>;
  stopServer(): Promise<void>;
  broadcastEvent(options: { event: unknown }): Promise<{ deliveredTo: number }>;
  getMediaFingerprint(options: { mediaId: string }): Promise<{
    mediaId: string;
    filename: string;
    sizeBytes: number;
    durationSec: number;
    mimeType: string;
    sha256: string;
  }>;
  getRoomInfo(options: {
    address: string;
    port: number;
    roomCode: string;
  }): Promise<{
    protocol: string;
    protocolVersion: number;
    roomId: string;
    roomCode: string;
    mediaId: string;
    authRequired: boolean;
    joinToken?: string;
  }>;
  startDiscovery(options: { roomCode?: string }): Promise<{ discoveryEnabled: boolean }>;
  stopDiscovery(): Promise<void>;
  getDiscoveredRooms(): Promise<{
    rooms: Array<{
      roomId: string;
      roomCode: string;
      address: string;
      port: number;
    }>;
  }>;
};

export const MediaDockProjector =
  registerPlugin<MediaDockProjectorPlugin>("MediaDockProjector");
