import type { ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { LibraryItem } from "@/services/types.ts";

vi.mock("@tanstack/react-router", () => ({
  createFileRoute: () => (route: unknown) => route,
  Link: ({
    children,
    to,
  }: {
    children: ReactNode;
    to: string;
  }) => <a href={to}>{children}</a>,
}));

import { CompletedLibraryCard } from "./completed.tsx";

const item: LibraryItem = {
  id: "completed-video",
  kind: "video",
  filename: "clip.mp4",
  title: "Completed clip",
  creator: "Device creator",
  thumbnailUrl: "https://example.com/clip.jpg",
  extension: "mp4",
  qualityLabel: "720p",
  height: 720,
  durationSec: 45,
  sizeBytes: 1200,
  downloadedAt: "2026-01-01T00:00:00.000Z",
  filePath: "",
  sourceUrl: "https://example.com/clip",
  platform: "other",
};

describe("CompletedLibraryCard", () => {
  it("opens playback when the poster is tapped", () => {
    const onOpen = vi.fn();

    render(
      <CompletedLibraryCard
        item={item}
        onOpen={onOpen}
        onCopy={vi.fn()}
        onRemove={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Watch Completed clip" }));

    expect(onOpen).toHaveBeenCalledWith(item);
  });
});
