import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { Capacitor } from "@capacitor/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  listDeviceMedia,
  requestDeviceMediaAccess,
} from "@/services/device-media.ts";
import {
  VideoCardGrid,
  VideoUploadPicker,
  type VideoCardOption,
} from "./video-picker.tsx";

vi.mock("@/services/device-media.ts", () => ({
  listDeviceMedia: vi.fn(),
  requestDeviceMediaAccess: vi.fn(),
}));

afterEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("VideoCardGrid", () => {
  it("renders more cards as the user scrolls through a large video list", async () => {
    let revealNextBatch: (() => void) | undefined;
    class MockIntersectionObserver implements IntersectionObserver {
      readonly root: Element | Document | null;
      readonly rootMargin: string;
      readonly scrollMargin = "";
      readonly thresholds: ReadonlyArray<number>;

      constructor(
        private readonly callback: IntersectionObserverCallback,
        options?: IntersectionObserverInit,
      ) {
        this.root = options?.root ?? null;
        this.rootMargin = options?.rootMargin ?? "";
        this.thresholds = Array.isArray(options?.threshold)
          ? options.threshold
          : [options?.threshold ?? 0];
      }

      observe(target: Element) {
        revealNextBatch = () => {
          const bounds = target.getBoundingClientRect();
          this.callback(
            [
              {
                boundingClientRect: bounds,
                intersectionRatio: 1,
                intersectionRect: bounds,
                isIntersecting: true,
                rootBounds: null,
                target,
                time: 0,
              },
            ],
            this,
          );
        };
      }

      disconnect() {}
      unobserve() {}
      takeRecords() {
        return [];
      }
    }

    vi.stubGlobal("IntersectionObserver", MockIntersectionObserver);
    const items: VideoCardOption[] = Array.from({ length: 50 }, (_, index) => ({
      id: `video-${index}`,
      title: `Video ${index}`,
      creator: "Device",
      thumbnailUrl: "",
      durationSec: 30,
      sizeBytes: 1234,
    }));

    render(<VideoCardGrid items={items} selectedId="" onSelect={vi.fn()} />);

    expect(screen.getAllByRole("button", { name: /Video \d+/ })).toHaveLength(
      36,
    );
    await waitFor(() => expect(revealNextBatch).toBeDefined());
    act(() => revealNextBatch?.());
    await waitFor(() =>
      expect(screen.getAllByRole("button", { name: /Video \d+/ })).toHaveLength(
        50,
      ),
    );
  });
});

describe("VideoUploadPicker", () => {
  it("shows device thumbnails and returns the selected native URI", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    vi.mocked(requestDeviceMediaAccess).mockResolvedValue({
      granted: true,
      audioGranted: true,
      videoGranted: true,
      videoSelectedOnly: false,
    });
    vi.mocked(listDeviceMedia).mockResolvedValue({
      items: [
        {
          id: "video:42",
          kind: "video",
          title: "Weekend trip",
          creator: "Device",
          filename: "trip.mp4",
          relativePath: "Movies/trip.mp4",
          uri: "http://localhost/trip.mp4",
          nativeUri: "content://media/external/video/42",
          thumbnailUrl: "http://localhost/trip-thumb.jpg",
          mimeType: "video/mp4",
          durationSec: 30,
          sizeBytes: 1234,
          dateAdded: 1,
        },
      ],
      nextOffset: 1,
      hasMore: false,
    });
    const onChange = vi.fn();

    render(
      <VideoUploadPicker
        value={null}
        onChange={onChange}
        label="Select video"
      />,
    );

    fireEvent.click(
      screen.getByRole("button", { name: "Show videos on this device" }),
    );

    const card = await screen.findByRole("button", { name: /Weekend trip/ });
    expect(card.querySelector("img")).toHaveAttribute(
      "src",
      "http://localhost/trip-thumb.jpg",
    );
    fireEvent.click(card);

    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith({
        kind: "device",
        uri: "content://media/external/video/42",
        filename: "trip.mp4",
        sizeBytes: 1234,
      });
    });
  });
});
