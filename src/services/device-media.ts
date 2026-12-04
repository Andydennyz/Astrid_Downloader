import { Capacitor } from "@capacitor/core";
import {
  checkDeviceMediaPermissions,
  copyDeviceMedia as copyNativeDeviceMedia,
  deleteDeviceMedia as deleteNativeDeviceMedia,
  listDeviceMedia as listNativeDeviceMedia,
  moveDeviceMedia as moveNativeDeviceMedia,
  renameDeviceMedia as renameNativeDeviceMedia,
  requestLegacyStoragePermission,
  requestDeviceMediaPermissions,
  shareDeviceMedia as shareNativeDeviceMedia,
} from "./native-storage.ts";
import { ServiceError } from "./errors.ts";

export type DeviceMediaKind = "all" | "audio" | "video";
export type DeviceMediaSort =
  "newest" | "oldest" | "largest" | "smallest" | "name-asc" | "name-desc";

export type DeviceMediaItem = {
  id: string;
  kind: "audio" | "video";
  title: string;
  creator: string;
  filename: string;
  relativePath: string;
  uri: string;
  nativeUri?: string;
  thumbnailUrl: string;
  mimeType: string;
  durationSec: number;
  sizeBytes: number;
  dateAdded: number;
};

export type DeviceMediaAccess = {
  granted: boolean;
  audioGranted: boolean;
  videoGranted: boolean;
  videoSelectedOnly: boolean;
};

export async function requestDeviceMediaAccess(): Promise<DeviceMediaAccess> {
  if (Capacitor.getPlatform() !== "android") {
    throw new ServiceError(
      "UNAVAILABLE",
      "The device media library is currently available in the Android app.",
    );
  }
  return requestDeviceMediaPermissions();
}

export async function checkDeviceMediaAccess(): Promise<DeviceMediaAccess> {
  if (Capacitor.getPlatform() !== "android") {
    throw new ServiceError(
      "UNAVAILABLE",
      "The device media library is currently available in the Android app.",
    );
  }
  return checkDeviceMediaPermissions();
}

export async function listDeviceMedia(options: {
  kind: DeviceMediaKind;
  offset: number;
  limit?: number;
  sort?: DeviceMediaSort;
}) {
  if (Capacitor.getPlatform() !== "android") {
    throw new ServiceError(
      "UNAVAILABLE",
      "The device media library is currently available in the Android app.",
    );
  }
  const page = await listNativeDeviceMedia({
    kind: options.kind,
    offset: options.offset,
    limit: options.limit ?? 30,
    ...(options.sort ? { sort: options.sort } : {}),
  });
  return {
    ...page,
    items: page.items.map((item) => ({
      ...item,
      nativeUri: item.uri,
      uri: Capacitor.convertFileSrc(item.uri),
    })),
  };
}

function requireAndroid() {
  if (Capacitor.getPlatform() !== "android") {
    throw new ServiceError(
      "UNAVAILABLE",
      "Device media actions are currently available in the Android app.",
    );
  }
}

export async function shareDeviceMedia(mediaId: string) {
  requireAndroid();
  await shareNativeDeviceMedia(mediaId);
}

export async function shareMediaSource(source: {
  playbackId?: string;
  title: string;
  url: string;
  sourceUrl?: string;
}) {
  const nativeMediaId = source.playbackId?.match(/^(audio|video):\d+$/)
    ? source.playbackId
    : null;
  if (Capacitor.getPlatform() === "android" && nativeMediaId) {
    await shareDeviceMedia(nativeMediaId);
    return;
  }

  const url = source.sourceUrl ?? source.url;
  if (typeof navigator !== "undefined" && navigator.share) {
    await navigator.share({ title: source.title, url });
    return;
  }
  if (typeof navigator !== "undefined" && navigator.clipboard) {
    await navigator.clipboard.writeText(url);
    return;
  }
  throw new ServiceError(
    "UNAVAILABLE",
    "Sharing is unavailable for this media on this device.",
  );
}

export async function deleteDeviceMedia(mediaId: string) {
  requireAndroid();
  await requestLegacyStoragePermission();
  return deleteNativeDeviceMedia(mediaId);
}

export async function renameDeviceMedia(mediaId: string, filename: string) {
  requireAndroid();
  await requestLegacyStoragePermission();
  return renameNativeDeviceMedia(mediaId, filename);
}

export async function moveDeviceMedia(mediaId: string, relativePath: string) {
  requireAndroid();
  await requestLegacyStoragePermission();
  return moveNativeDeviceMedia(mediaId, relativePath);
}

export async function copyDeviceMedia(
  mediaId: string,
  filename: string,
  relativePath: string,
) {
  requireAndroid();
  await requestLegacyStoragePermission();
  return copyNativeDeviceMedia(mediaId, filename, relativePath);
}
