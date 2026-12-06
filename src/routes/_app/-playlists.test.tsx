import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHANNEL_FAVORITES_STORAGE_KEY,
  savePlaylists,
} from "@/services/playlist-storage.ts";

vi.mock("@/components/media-player-dialog.tsx", () => ({
  default: ({
    source,
    onClose,
    isChannelFavorite,
    onToggleChannelFavorite,
    channelNumber,
  }: {
    source: {
      title: string;
      url: string;
      isHls: boolean;
      element: "audio" | "video";
      channelNumber?: string;
      channelGroup?: string;
    };
    onClose: () => void;
    isChannelFavorite?: boolean;
    onToggleChannelFavorite?: () => void;
    channelNumber?: string;
  }) => (
    <div role="dialog" aria-label="Media player">
      <span>{source.title}</span>
      <span>{source.url}</span>
      <span>{source.element}</span>
      <span>{source.isHls ? "HLS" : "direct"}</span>
      <span>{channelNumber ?? source.channelNumber}</span>
      <span>{source.channelGroup}</span>
      <span>{isChannelFavorite ? "Favorite channel" : "Not favorite"}</span>
      {onToggleChannelFavorite && (
        <button type="button" onClick={onToggleChannelFavorite}>
          Toggle channel favorite
        </button>
      )}
      <button type="button" onClick={onClose}>
        Close player
      </button>
    </div>
  ),
}));

import { PlaylistsPage } from "./playlists.tsx";

beforeEach(() => {
  window.localStorage.clear();
  savePlaylists([
    {
      id: "playlist-1",
      title: "Test channels",
      sourceUrl: "https://example.com/channels.m3u",
      thumbnailUrl: null,
      channels: [
        {
          id: "channel-1",
          title: "Sample TV",
          url: "https://cdn.example.com/live.m3u8?token=test",
          logoUrl: null,
          group: "News",
        },
      ],
      importedAt: "2026-12-05T00:00:00.000Z",
      isFavorite: false,
    },
  ]);
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe("M3U playlists", () => {
  it("opens HLS channels in the visible video player", async () => {
    render(<PlaylistsPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Channels" }));
    fireEvent.click(screen.getByRole("button", { name: "Play Sample TV" }));

    const player = await screen.findByRole("dialog", {
      name: "Media player",
    });
    expect(player).toHaveTextContent("Sample TV");
    expect(player).toHaveTextContent(
      "https://cdn.example.com/live.m3u8?token=test",
    );
    expect(player).toHaveTextContent("video");
    expect(player).toHaveTextContent("HLS");

    fireEvent.click(screen.getByRole("button", { name: "Close player" }));
    expect(screen.queryByRole("dialog", { name: "Media player" })).toBeNull();
  });

  it("saves favorite channels and lists them in the favorite channels tab", async () => {
    render(<PlaylistsPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Channels" }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "Add Sample TV to favorite channels",
      }),
    );
    const favoritedHeart = screen
      .getByRole("button", {
        name: "Remove Sample TV from favorite channels",
      })
      .querySelector("svg");
    expect(favoritedHeart).toHaveClass("favorite-pop");
    fireEvent.click(screen.getByRole("tab", { name: "Favorite channels (1)" }));

    expect(screen.getAllByText("Sample TV")).toHaveLength(1);
    expect(
      window.localStorage.getItem(CHANNEL_FAVORITES_STORAGE_KEY),
    ).toContain("true");
  });

  it("passes M3U channel metadata to the player and supports favoriting there", async () => {
    const saved = JSON.parse(
      window.localStorage.getItem("mediadock.playlists.v1") ?? "[]",
    ) as Array<{
      channels: Array<Record<string, unknown>>;
    }>;
    saved[0]!.channels[0]!.channelNumber = "10010";
    saved[0]!.channels[0]!.group = "News";
    window.localStorage.setItem(
      "mediadock.playlists.v1",
      JSON.stringify(saved),
    );
    render(<PlaylistsPage />);

    fireEvent.click(await screen.findByRole("button", { name: "Channels" }));
    fireEvent.click(screen.getByRole("button", { name: "Play Sample TV" }));

    expect(await screen.findByText("10010")).toBeVisible();
    expect(screen.getByText("News")).toBeVisible();
    fireEvent.click(
      screen.getByRole("button", { name: "Toggle channel favorite" }),
    );
    expect(screen.getByText("Favorite channel")).toBeVisible();
    expect(
      window.localStorage.getItem(CHANNEL_FAVORITES_STORAGE_KEY),
    ).toContain("true");
  });
});
