import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Capacitor } from "@capacitor/core";

const {
  checkDeviceMediaPermissions,
  copyDeviceMedia,
  deleteDeviceMedia,
  listDeviceMedia,
  moveDeviceMedia,
  renameDeviceMedia,
  requestLegacyStoragePermission,
  requestDeviceMediaPermissions,
  shareDeviceMedia,
} = vi.hoisted(() => ({
  checkDeviceMediaPermissions: vi.fn(),
  copyDeviceMedia: vi.fn(),
  deleteDeviceMedia: vi.fn(),
  listDeviceMedia: vi.fn(),
  moveDeviceMedia: vi.fn(),
  renameDeviceMedia: vi.fn(),
  requestLegacyStoragePermission: vi.fn(),
  requestDeviceMediaPermissions: vi.fn(),
  shareDeviceMedia: vi.fn(),
}));

vi.mock("./native-storage.ts", () => ({
  checkDeviceMediaPermissions,
  copyDeviceMedia,
  deleteDeviceMedia,
  listDeviceMedia,
  moveDeviceMedia,
  renameDeviceMedia,
  requestLegacyStoragePermission,
  requestDeviceMediaPermissions,
  shareDeviceMedia,
}));

import {
  checkDeviceMediaAccess,
  copyDeviceMedia as copyMedia,
  deleteDeviceMedia as deleteMedia,
  listDeviceMedia as loadDeviceMedia,
  moveDeviceMedia as moveMedia,
  renameDeviceMedia as renameMedia,
  requestDeviceMediaAccess,
  shareDeviceMedia as shareMedia,
} from "./device-media.ts";

describe("device media adapter", () => {
  beforeEach(() => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    vi.spyOn(Capacitor, "convertFileSrc").mockImplementation(
      (uri) => `webview:${uri}`,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  it("requests only the native library access state", async () => {
    const permissions = {
      granted: true,
      audioGranted: true,
      videoGranted: true,
      videoSelectedOnly: false,
    };
    requestDeviceMediaPermissions.mockResolvedValue(permissions);

    await expect(requestDeviceMediaAccess()).resolves.toEqual(permissions);
    expect(requestDeviceMediaPermissions).toHaveBeenCalledOnce();
  });

  it("checks existing Android permissions without requesting them", async () => {
    const permissions = {
      granted: true,
      audioGranted: true,
      videoGranted: true,
      videoSelectedOnly: false,
    };
    checkDeviceMediaPermissions.mockResolvedValue(permissions);

    await expect(checkDeviceMediaAccess()).resolves.toEqual(permissions);
    expect(checkDeviceMediaPermissions).toHaveBeenCalledOnce();
    expect(requestDeviceMediaPermissions).not.toHaveBeenCalled();
  });

  it("converts MediaStore content URIs for in-app playback", async () => {
    listDeviceMedia.mockResolvedValue({
      items: [
        {
          id: "video:42",
          kind: "video",
          title: "Phone video",
          creator: "On this device",
          filename: "clip.mp4",
          relativePath: "Movies/Clips/",
          uri: "content://media/external/video/media/42",
          thumbnailUrl: "data:image/jpeg;base64,abc",
          mimeType: "video/mp4",
          durationSec: 30,
          sizeBytes: 1200,
          dateAdded: 1_767_225_600_000,
        },
      ],
      nextOffset: 30,
      hasMore: false,
    });

    const page = await loadDeviceMedia({ kind: "video", offset: 0 });

    expect(listDeviceMedia).toHaveBeenCalledWith({
      kind: "video",
      offset: 0,
      limit: 30,
    });
    expect(page.items[0]?.uri).toBe(
      "webview:content://media/external/video/media/42",
    );
    expect(page.items[0]?.relativePath).toBe("Movies/Clips/");
    expect(page.items[0]?.thumbnailUrl).toBe("data:image/jpeg;base64,abc");
  });

  it("refuses to access a phone media library from the web app", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("web");

    await expect(requestDeviceMediaAccess()).rejects.toThrow(
      "The device media library is currently available in the Android app.",
    );
    expect(requestDeviceMediaPermissions).not.toHaveBeenCalled();
  });

  it("delegates Android file management actions to the native media library", async () => {
    deleteDeviceMedia.mockResolvedValue({ deleted: true });
    renameDeviceMedia.mockResolvedValue({ updated: true });
    moveDeviceMedia.mockResolvedValue({ updated: true });
    copyDeviceMedia.mockResolvedValue({ copied: true });
    shareDeviceMedia.mockResolvedValue(undefined);
    requestLegacyStoragePermission.mockResolvedValue({ granted: true });

    await expect(deleteMedia("video:42")).resolves.toEqual({ deleted: true });
    await expect(renameMedia("video:42", "renamed.mp4")).resolves.toEqual({
      updated: true,
    });
    await expect(moveMedia("video:42", "Movies/Favorites/")).resolves.toEqual({
      updated: true,
    });
    await expect(
      copyMedia("video:42", "Copy of clip.mp4", "Movies/Favorites/"),
    ).resolves.toEqual({ copied: true });
    await expect(shareMedia("video:42")).resolves.toBeUndefined();

    expect(deleteDeviceMedia).toHaveBeenCalledWith("video:42");
    expect(renameDeviceMedia).toHaveBeenCalledWith("video:42", "renamed.mp4");
    expect(moveDeviceMedia).toHaveBeenCalledWith(
      "video:42",
      "Movies/Favorites/",
    );
    expect(copyDeviceMedia).toHaveBeenCalledWith(
      "video:42",
      "Copy of clip.mp4",
      "Movies/Favorites/",
    );
    expect(shareDeviceMedia).toHaveBeenCalledWith("video:42");
    expect(requestLegacyStoragePermission).toHaveBeenCalledTimes(4);
  });
});
