import type { DeviceMediaItem } from "@/services/device-media.ts";

export type DeviceMediaGroup = {
  path: string;
  items: DeviceMediaItem[];
  sizeBytes: number;
};

export function groupDeviceMediaByPath(items: DeviceMediaItem[]) {
  const groups = new Map<string, DeviceMediaGroup>();
  for (const item of items) {
    const path =
      item.relativePath
        .replace(/\\/g, "/")
        .split("/")
        .filter(Boolean)
        .join("/") || "Unsorted";
    const group = groups.get(path) ?? { path, items: [], sizeBytes: 0 };
    group.items.push(item);
    group.sizeBytes += item.sizeBytes;
    groups.set(path, group);
  }
  return [...groups.values()];
}
