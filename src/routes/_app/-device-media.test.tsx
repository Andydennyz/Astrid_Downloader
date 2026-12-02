import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Capacitor } from "@capacitor/core";
import { PLAYLIST_STORAGE_KEY } from "@/services/playlist-storage.ts";

const {
  checkDeviceMediaAccess,
  copyDeviceMedia,
  deleteDeviceMedia,
  listDeviceMedia,
  moveDeviceMedia,
  renameDeviceMedia,
  requestDeviceMediaAccess,
  shareDeviceMedia,
} = vi.hoisted(() => ({
  checkDeviceMediaAccess: vi.fn(),
  copyDeviceMedia: vi.fn(),
  deleteDeviceMedia: vi.fn(),
  listDeviceMedia: vi.fn(),
  moveDeviceMedia: vi.fn(),
  renameDeviceMedia: vi.fn(),
  requestDeviceMediaAccess: vi.fn(),
  shareDeviceMedia: vi.fn(),
}));

vi.mock("@/services/device-media.ts", () => ({
  checkDeviceMediaAccess,
  copyDeviceMedia,
  deleteDeviceMedia,
  listDeviceMedia,
  moveDeviceMedia,
  renameDeviceMedia,
  requestDeviceMediaAccess,
  shareDeviceMedia,
}));

vi.mock("@/components/media-player-dialog.tsx", () => ({
  default: ({ source }: { source: { title: string } }) => (
    <div role="dialog" aria-label="Media player">
      {source.title}
    </div>
  ),
}));

import { DeviceMediaPage } from "./device-media.tsx";

const videoItem = {
  id: "video:1",
  kind: "video" as const,
  title: "Phone clip",
  creator: "On this device",
  filename: "clip.mp4",
  relativePath: "Movies/Clips/",
  uri: "file://clip.mp4",
  thumbnailUrl: "",
  mimeType: "video/mp4",
  durationSec: 42,
  sizeBytes: 1200,
  dateAdded: 1,
};
const audioItem = {
  ...videoItem,
  id: "audio:1",
  kind: "audio" as const,
  title: "Favorite track",
  creator: "Test artist",
  filename: "favorite.mp3",
  relativePath: "Music/",
  uri: "file://favorite.mp3",
  mimeType: "audio/mpeg",
};

const permissions = {
  granted: true,
  audioGranted: true,
  videoGranted: true,
  videoSelectedOnly: false,
};

beforeEach(() => {
  vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
  checkDeviceMediaAccess.mockResolvedValue(permissions);
  copyDeviceMedia.mockResolvedValue({ copied: true });
  deleteDeviceMedia.mockResolvedValue({ deleted: true });
  moveDeviceMedia.mockResolvedValue({ updated: true });
  renameDeviceMedia.mockResolvedValue({ updated: true });
  shareDeviceMedia.mockResolvedValue(undefined);
  listDeviceMedia.mockImplementation(({ kind }: { kind: string }) =>
    Promise.resolve({
      items: kind === "video" ? [videoItem] : [],
      nextOffset: 1,
      hasMore: false,
    }),
  );
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

describe("Device Media page", () => {
  it("groups device media into folders and plays a selected media card", async () => {
    render(<DeviceMediaPage />);

    fireEvent.click(await screen.findByRole("button", { name: "List view" }));
    expect(screen.getByRole("button", { name: "List view" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Open folder Movies/Clips" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Watch Phone clip" }));

    expect(
      await screen.findByRole("dialog", { name: "Media player" }),
    ).toHaveTextContent("Phone clip");
  });

  it("switches between separate video and audio libraries", async () => {
    render(<DeviceMediaPage />);
    await screen.findByRole("button", { name: "Open folder Movies/Clips" });

    fireEvent.click(screen.getByRole("button", { name: "Audio" }));

    await waitFor(() => {
      expect(listDeviceMedia).toHaveBeenLastCalledWith({
        kind: "audio",
        offset: 0,
        limit: 30,
        sort: "newest",
      });
    });
  });

  it("shows saved playlists and liked songs and applies audio sort choices", async () => {
    window.localStorage.setItem(
      PLAYLIST_STORAGE_KEY,
      JSON.stringify([
        {
          id: "playlist-1",
          title: "Morning Mix",
          sourceUrl: "https://example.com/mix.m3u",
          thumbnailUrl: null,
          channels: [
            {
              id: "channel-1",
              title: "Track",
              url: "https://example.com/track.mp3",
              logoUrl: null,
              group: null,
            },
          ],
          importedAt: "2026-01-01T00:00:00.000Z",
          isFavorite: false,
        },
      ]),
    );
    listDeviceMedia.mockImplementation(({ kind }: { kind: string }) =>
      Promise.resolve({
        items: kind === "audio" ? [audioItem] : [videoItem],
        nextOffset: 1,
        hasMore: false,
      }),
    );
    render(<DeviceMediaPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Audio" }));
    fireEvent.click(screen.getByRole("tab", { name: "Songs" }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Add Favorite track to favorites",
      }),
    );
    fireEvent.click(screen.getByRole("tab", { name: "Playlist" }));

    expect(await screen.findByText("Morning Mix")).toBeVisible();
    expect(screen.getByText("Liked songs")).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: "Remove Favorite track from favorites",
      }),
    ).toBeVisible();

    fireEvent.click(screen.getByRole("tab", { name: "Songs" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Sort by" }), {
      target: { value: "name-asc" },
    });

    await waitFor(() => {
      expect(listDeviceMedia).toHaveBeenLastCalledWith({
        kind: "audio",
        offset: 0,
        limit: 30,
        sort: "name-asc",
      });
    });
  });

  it("offers file actions on a media card and applies a rename", async () => {
    render(<DeviceMediaPage />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Open folder Movies/Clips" }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Actions for Phone clip" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.change(screen.getByRole("textbox", { name: "File name" }), {
      target: { value: "renamed-clip.mp4" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save name" }));

    await waitFor(() => {
      expect(renameDeviceMedia).toHaveBeenCalledWith(
        "video:1",
        "renamed-clip.mp4",
      );
    });
  });

  it("automatically loads the next media page instead of showing a load-more button", async () => {
    listDeviceMedia
      .mockResolvedValueOnce({
        items: [videoItem],
        nextOffset: 1,
        hasMore: true,
      })
      .mockResolvedValueOnce({
        items: [{ ...videoItem, id: "video:2", title: "Next clip" }],
        nextOffset: 2,
        hasMore: false,
      });

    render(<DeviceMediaPage />);

    await waitFor(() => {
      expect(listDeviceMedia).toHaveBeenCalledWith({
        kind: "video",
        offset: 1,
        limit: 30,
      });
    });
    expect(screen.queryByRole("button", { name: "Load more" })).toBeNull();
  });
});
