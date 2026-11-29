import { describe, expect, it } from "vitest";
import { groupDeviceMediaByPath } from "./device-media-view.ts";
import type { DeviceMediaItem } from "@/services/device-media.ts";

function mediaItem(
  id: string,
  relativePath: string,
  sizeBytes = 100,
): DeviceMediaItem {
  return {
    id,
    kind: "video",
    title: id,
    creator: "On this device",
    filename: `${id}.mp4`,
    relativePath,
    uri: `file://${id}`,
    thumbnailUrl: "",
    mimeType: "video/mp4",
    durationSec: 30,
    sizeBytes,
    dateAdded: 1,
  };
}

describe("device media path groups", () => {
  it("groups items by normalized folder path and totals their sizes", () => {
    const groups = groupDeviceMediaByPath([
      mediaItem("one", "Movies\\Clips\\"),
      mediaItem("two", "Movies/Clips", 250),
      mediaItem("three", "DCIM/Camera"),
    ]);

    expect(groups).toEqual([
      {
        path: "Movies/Clips",
        items: [
          expect.objectContaining({ id: "one" }),
          expect.objectContaining({ id: "two" }),
        ],
        sizeBytes: 350,
      },
      {
        path: "DCIM/Camera",
        items: [expect.objectContaining({ id: "three" })],
        sizeBytes: 100,
      },
    ]);
  });

  it("places media without a relative path in an Unsorted group", () => {
    expect(groupDeviceMediaByPath([mediaItem("unknown", "")])[0]?.path).toBe(
      "Unsorted",
    );
  });
});
