import {
  Capacitor,
  registerPlugin,
  type PluginListenerHandle,
} from "@capacitor/core";

export type TransferDevice = {
  deviceId: string;
  name: string;
  address: string;
  port: number;
};

export type TransferFile = {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
};

export type TransferHistoryEntry = {
  id: string;
  peerName: string;
  direction: "sent" | "received";
  fileNames: string[];
  sizeBytes: number;
  status: string;
  updatedAt: number;
  error?: string;
};

export type IncomingTransfer = {
  transferId: string;
  senderName: string;
  files: Array<Pick<TransferFile, "name" | "mimeType" | "sizeBytes">>;
  totalBytes: number;
  expiresAt?: number;
};

export type TransferState = {
  devices: TransferDevice[];
  isDiscovering: boolean;
  isReceiving: boolean;
  pairingCode: string | null;
  pairCodeExpiresAt: number;
  deviceId: string;
  deviceName: string;
  port: number;
  localAddress: string | null;
  receiveFolderName: string | null;
  selectedFiles: TransferFile[];
  history: TransferHistoryEntry[];
  incomingRequests: IncomingTransfer[];
};

export type TransferEvent =
  | { type: "device-found"; device: TransferDevice }
  | { type: "device-lost"; deviceId: string }
  | {
      type: "incoming-request";
      transferId: string;
      senderName: string;
      files: IncomingTransfer["files"];
      totalBytes: number;
      expiresAt: number;
    }
  | {
      type: "transfer-update";
      transferId: string;
      direction: "sent" | "received";
      peerName: string;
      fileNames: string[];
      totalBytes: number;
      transferredBytes: number;
      status: string;
      error?: string;
    }
  | { type: "error"; message: string }
  | { type: "receiving"; enabled: boolean }
  | { type: "discovery"; active: boolean }
  | { type: "file-received"; name: string; uri: string };

type NativeTransferPlugin = {
  requestNotificationPermission(): Promise<{ granted: boolean }>;
  startDiscovery(): Promise<TransferState>;
  stopDiscovery(): Promise<TransferState>;
  refreshDiscovery(): Promise<TransferState>;
  setReceivingEnabled(options: { enabled: boolean }): Promise<TransferState>;
  renewPairingCode(): Promise<TransferState>;
  pickFiles(): Promise<{ cancelled: boolean; files: TransferFile[] }>;
  chooseReceiveFolder(): Promise<{ cancelled: boolean; folderName?: string }>;
  getState(): Promise<TransferState>;
  sendFiles(options: {
    deviceId: string;
    pairingCode: string;
    fileIds: string[];
  }): Promise<{ transferId: string }>;
  acceptTransfer(options: { transferId: string }): Promise<void>;
  rejectTransfer(options: { transferId: string }): Promise<void>;
  cancelTransfer(options: { transferId: string }): Promise<void>;
  removeSelectedFile(options: { fileId: string }): Promise<void>;
  clearHistory(options?: { transferId?: string }): Promise<void>;
  addListener(
    eventName: "transferEvent",
    listener: (event: TransferEvent) => void,
  ): Promise<PluginListenerHandle>;
};

const NativeTransfer =
  registerPlugin<NativeTransferPlugin>("MediaDockTransfer");

export function isNativeTransferAvailable() {
  return Capacitor.getPlatform() === "android";
}

export const transferNative = {
  requestNotificationPermission: () =>
    NativeTransfer.requestNotificationPermission(),
  startDiscovery: () => NativeTransfer.startDiscovery(),
  stopDiscovery: () => NativeTransfer.stopDiscovery(),
  refreshDiscovery: () => NativeTransfer.refreshDiscovery(),
  setReceivingEnabled: (enabled: boolean) =>
    NativeTransfer.setReceivingEnabled({ enabled }),
  renewPairingCode: () => NativeTransfer.renewPairingCode(),
  pickFiles: () => NativeTransfer.pickFiles(),
  chooseReceiveFolder: () => NativeTransfer.chooseReceiveFolder(),
  getState: () => NativeTransfer.getState(),
  sendFiles: (options: {
    deviceId: string;
    pairingCode: string;
    fileIds: string[];
  }) => NativeTransfer.sendFiles(options),
  acceptTransfer: (transferId: string) =>
    NativeTransfer.acceptTransfer({ transferId }),
  rejectTransfer: (transferId: string) =>
    NativeTransfer.rejectTransfer({ transferId }),
  cancelTransfer: (transferId: string) =>
    NativeTransfer.cancelTransfer({ transferId }),
  removeSelectedFile: (fileId: string) =>
    NativeTransfer.removeSelectedFile({ fileId }),
  clearHistory: (transferId?: string) =>
    NativeTransfer.clearHistory(transferId ? { transferId } : undefined),
  addListener: (listener: (event: TransferEvent) => void) =>
    NativeTransfer.addListener("transferEvent", listener),
};
