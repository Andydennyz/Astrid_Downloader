import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadJob, HistoryEntry } from "./types.ts";
import {
  clearLocalHistory,
  historyEntryFromJob,
  HISTORY_STORAGE_KEY,
  libraryItemFromHistory,
  loadLocalHistory,
  mergeHistoryEntries,
  rememberLocalHistory,
  removeLocalHistory,
  saveLocalHistory,
} from "./history-storage.ts";

const localEntry: HistoryEntry = {
  id: "hist_local",
  title: "Local download",
  creator: "Creator",
  thumbnailUrl: "https://example.com/thumb.jpg",
  sourceUrl: "https://example.com/video",
  platform: "other",
  kind: "video",
  status: "completed",
  durationSec: 60,
  extension: "mp4",
  qualityLabel: "720p",
  timestamp: "2026-11-25T10:00:00.000Z",
};

describe("device history storage", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("persists local records, removes individual entries, and clears all history", () => {
    rememberLocalHistory(localEntry);
    expect(loadLocalHistory()).toEqual([localEntry]);

    rememberLocalHistory({ ...localEntry, title: "Updated download" });
    expect(loadLocalHistory()[0].title).toBe("Updated download");

    removeLocalHistory(localEntry.id);
    expect(loadLocalHistory()).toEqual([]);

    saveLocalHistory([localEntry]);
    clearLocalHistory();
    expect(window.localStorage.getItem(HISTORY_STORAGE_KEY)).toBe("[]");
  });

  it("bounds the local history cache", () => {
    const entries = Array.from({ length: 300 }, (_, index) => ({
      ...localEntry,
      id: `hist_${index}`,
    }));

    saveLocalHistory(entries);

    expect(loadLocalHistory()).toHaveLength(250);
  });

  it("shrinks the cache when browser storage is full", () => {
    const entries = Array.from({ length: 300 }, (_, index) => ({
      ...localEntry,
      id: `hist_${index}`,
    }));
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    setItem.mockImplementationOnce(() => {
      throw new DOMException("Storage full", "QuotaExceededError");
    });

    saveLocalHistory(entries);

    expect(setItem).toHaveBeenCalledTimes(2);
    expect(loadLocalHistory()).toHaveLength(50);
    setItem.mockRestore();
  });

  it("removes the cache if the reduced write also exceeds storage", () => {
    const entries = Array.from({ length: 300 }, (_, index) => ({
      ...localEntry,
      id: `hist_${index}`,
    }));
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const removeItem = vi.spyOn(Storage.prototype, "removeItem");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    setItem
      .mockImplementationOnce(() => {
        throw new DOMException("Storage full", "QuotaExceededError");
      })
      .mockImplementationOnce(() => {
        throw new DOMException("Storage full", "QuotaExceededError");
      });

    saveLocalHistory(entries);

    expect(setItem).toHaveBeenCalledTimes(2);
    expect(removeItem).toHaveBeenCalledWith(HISTORY_STORAGE_KEY);
    expect(loadLocalHistory()).toEqual([]);
    setItem.mockRestore();
    removeItem.mockRestore();
    warn.mockRestore();
  });

  it("prefers database rows when merging metadata with the same id", () => {
    const updatedEntry = { ...localEntry, title: "Database title" };
    expect(mergeHistoryEntries([updatedEntry], [localEntry])).toEqual([
      updatedEntry,
    ]);
  });

  it("creates a library card model from completed local history", () => {
    expect(
      libraryItemFromHistory({
        ...localEntry,
        id: "hist_job-1",
        sourceUrl: "https://www.youtube.com/watch?v=clip",
        qualityLabel: "1080p",
        filename: "MediaDock/videos/clip.mp4",
        sizeBytes: 1200,
      }),
    ).toMatchObject({
      id: "lib_job-1",
      kind: "video",
      filename: "MediaDock/videos/clip.mp4",
      height: 1080,
      sizeBytes: 1200,
      platform: "youtube",
      filePath: "",
    });
  });

  it("creates a local history record when a download reaches a final state", () => {
    const job: DownloadJob = {
      id: "job-1",
      request: {
        sourceUrl: "https://example.com/video",
        title: "Downloaded video",
        creator: "Creator",
        thumbnailUrl: "https://example.com/thumb.jpg",
        durationSec: 42,
        selection: {
          mode: "video",
          videoQuality: "720p",
          audioFormat: "best",
          container: "mp4",
        },
        destination: ".",
      },
      kind: "video",
      extension: "mp4",
      qualityLabel: "720p",
      status: "completed",
      progress: 1,
      downloadedBytes: 1000,
      totalBytes: 1000,
      speedBps: null,
      etaSec: null,
      createdAt: "2026-11-25T10:00:00.000Z",
      completedAt: "2026-11-25T10:01:00.000Z",
      filePath: "downloads/video.mp4",
    };

    expect(historyEntryFromJob(job)).toMatchObject({
      id: "hist_job-1",
      title: "Downloaded video",
      status: "completed",
      filePath: "downloads/video.mp4",
      libraryId: "lib_job-1",
      filename: "video.mp4",
    });
    expect(historyEntryFromJob({ ...job, status: "downloading" })).toBeNull();
  });
});
