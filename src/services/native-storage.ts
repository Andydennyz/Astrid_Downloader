import { registerPlugin, type PluginListenerHandle } from "@capacitor/core";

type MediaDockStoragePlugin = {
  readClipboardText(): Promise<{ text: string }>;
  getInitialSharedText(): Promise<{ text: string }>;
  addListener(
    eventName: "sharedText",
    listener: (event: { text: string }) => void,
  ): Promise<PluginListenerHandle>;
  requestLegacyStoragePermission(): Promise<{ granted: boolean }>;
  requestDeviceMediaPermissions(): Promise<{
    granted: boolean;
    audioGranted: boolean;
    videoGranted: boolean;
    videoSelectedOnly: boolean;
  }>;
  checkDeviceMediaPermissions(): Promise<{
    granted: boolean;
    audioGranted: boolean;
    videoGranted: boolean;
    videoSelectedOnly: boolean;
  }>;
  requestDownloadNotificationPermission(): Promise<{ granted: boolean }>;
  listDeviceMedia(options: {
    kind: "all" | "audio" | "video";
    offset: number;
    limit: number;
    sort?:
      "newest" | "oldest" | "largest" | "smallest" | "name-asc" | "name-desc";
  }): Promise<{
    items: Array<{
      id: string;
      kind: "audio" | "video";
      title: string;
      creator: string;
      filename: string;
      relativePath: string;
      uri: string;
      thumbnailUrl: string;
      mimeType: string;
      durationSec: number;
      sizeBytes: number;
      dateAdded: number;
    }>;
    nextOffset: number;
    hasMore: boolean;
  }>;
  shareDeviceMedia(options: { mediaId: string }): Promise<void>;
  deleteDeviceMedia(options: {
    mediaId: string;
  }): Promise<{ deleted: boolean }>;
  renameDeviceMedia(options: {
    mediaId: string;
    filename: string;
  }): Promise<{ updated: boolean }>;
  moveDeviceMedia(options: {
    mediaId: string;
    relativePath: string;
  }): Promise<{ updated: boolean }>;
  copyDeviceMedia(options: {
    mediaId: string;
    filename: string;
    relativePath: string;
  }): Promise<{ copied: boolean }>;
  downloadToDownloads(options: {
    url: string;
    filename: string;
    relativeDirectory: string;
    appUpdate?: boolean;
  }): Promise<{ path: string }>;
  getDownloadUri(options: { relativePath: string }): Promise<{ uri: string }>;
  installDownloadedApk(options: {
    relativePath: string;
  }): Promise<{ started: boolean }>;
  deleteFromDownloads(options: {
    relativePath: string;
  }): Promise<{ deleted: boolean }>;
};

const MediaDockStorage =
  registerPlugin<MediaDockStoragePlugin>("MediaDockStorage");

export async function readNativeClipboardText() {
  return (await MediaDockStorage.readClipboardText()).text;
}

export function getInitialSharedText() {
  return MediaDockStorage.getInitialSharedText();
}

export function addSharedTextListener(
  listener: (event: { text: string }) => void,
) {
  return MediaDockStorage.addListener("sharedText", listener);
}

export function requestLegacyStoragePermission() {
  return MediaDockStorage.requestLegacyStoragePermission();
}

export function requestDeviceMediaPermissions() {
  return MediaDockStorage.requestDeviceMediaPermissions();
}

export function checkDeviceMediaPermissions() {
  return MediaDockStorage.checkDeviceMediaPermissions();
}

export function requestDownloadNotificationPermission() {
  return MediaDockStorage.requestDownloadNotificationPermission();
}

export function listDeviceMedia(
  options: Parameters<MediaDockStoragePlugin["listDeviceMedia"]>[0],
) {
  return MediaDockStorage.listDeviceMedia(options);
}

export function shareDeviceMedia(mediaId: string) {
  return MediaDockStorage.shareDeviceMedia({ mediaId });
}

export function deleteDeviceMedia(mediaId: string) {
  return MediaDockStorage.deleteDeviceMedia({ mediaId });
}

export function renameDeviceMedia(mediaId: string, filename: string) {
  return MediaDockStorage.renameDeviceMedia({ mediaId, filename });
}

export function moveDeviceMedia(mediaId: string, relativePath: string) {
  return MediaDockStorage.moveDeviceMedia({ mediaId, relativePath });
}

export function copyDeviceMedia(
  mediaId: string,
  filename: string,
  relativePath: string,
) {
  return MediaDockStorage.copyDeviceMedia({
    mediaId,
    filename,
    relativePath,
  });
}

export function downloadToDownloads(
  options: Parameters<MediaDockStoragePlugin["downloadToDownloads"]>[0],
) {
  return MediaDockStorage.downloadToDownloads(options);
}

export function getDownloadUri(
  options: Parameters<MediaDockStoragePlugin["getDownloadUri"]>[0],
) {
  return MediaDockStorage.getDownloadUri(options);
}

export function installDownloadedApk(
  options: Parameters<MediaDockStoragePlugin["installDownloadedApk"]>[0],
) {
  return MediaDockStorage.installDownloadedApk(options);
}

export function deleteFromDownloads(
  options: Parameters<MediaDockStoragePlugin["deleteFromDownloads"]>[0],
) {
  return MediaDockStorage.deleteFromDownloads(options);
}
