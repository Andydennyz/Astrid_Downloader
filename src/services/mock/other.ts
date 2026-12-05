import type {
  FileSystemService,
  HistoryService,
  LibraryService,
  SettingsService,
  StatsService,
} from "@/services/contracts.ts";
import {
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
} from "@/services/settings-storage.ts";
import type { ActivityPoint } from "@/services/types.ts";
import { writeClipboardText } from "@/lib/clipboard.ts";
import { DEFAULT_ROOT } from "./data.ts";
import { delay, mockDb } from "./store.ts";
import { ServiceError } from "@/services/errors.ts";

export function createMockLibraryService(): LibraryService {
  return {
    async list(query) {
      await delay(350);
      const search = query?.search?.trim().toLowerCase();
      return mockDb.library.filter((item) => {
        if (query?.kind && item.kind !== query.kind) return false;
        if (!search) return true;
        return [item.title, item.creator, item.filename].some((v) =>
          v.toLowerCase().includes(search),
        );
      });
    },
    async remove(itemId) {
      await delay(150);
      mockDb.removeLibraryItem(itemId);
    },
    async regenerateThumbnails() {
      throw new ServiceError(
        "UNAVAILABLE",
        "Video preview generation requires the online backend.",
      );
    },
    async createGif() {
      throw new ServiceError(
        "UNAVAILABLE",
        "GIF creation requires the online backend.",
      );
    },
    async createGifFromDevice() {
      throw new ServiceError(
        "UNAVAILABLE",
        "GIF creation requires the online backend.",
      );
    },
    async prepareHls() {
      throw new ServiceError(
        "UNAVAILABLE",
        "HLS streaming requires the online backend.",
      );
    },
    async prepareHlsFromDevice() {
      throw new ServiceError(
        "UNAVAILABLE",
        "HLS streaming requires the online backend.",
      );
    },
    async getHlsPlaybackSource() {
      throw new ServiceError(
        "UNAVAILABLE",
        "HLS streaming requires the online backend.",
      );
    },
    subscribe: (listener) => mockDb.libraryChanged.subscribe(listener),
  };
}

export function createMockHistoryService(): HistoryService {
  return {
    async list() {
      await delay(350);
      return [...mockDb.history];
    },
    async remember(entry) {
      mockDb.addHistory(entry);
    },
    async remove(entryId) {
      await delay(120);
      mockDb.removeHistory(entryId);
    },
    async clear() {
      await delay(200);
      mockDb.clearHistory();
    },
    subscribe: (listener) => mockDb.historyChanged.subscribe(listener),
  };
}

function dayKey(date: Date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function createMockStatsService(): StatsService {
  return {
    async getOverview(days) {
      await delay(400);
      const history = mockDb.history;
      const byDay = new Map<string, ActivityPoint>();
      for (let i = days - 1; i >= 0; i -= 1) {
        const d = new Date();
        d.setDate(d.getDate() - i);
        const key = dayKey(d);
        // A gentle baseline wave so the chart reads as long-term usage.
        const wave = Math.round(3 + 2 * Math.sin(i / 2.3) + (i % 3));
        byDay.set(key, {
          date: key,
          video: wave,
          audio: Math.max(1, wave - 2 + (i % 2)),
        });
      }
      for (const entry of history) {
        if (entry.status !== "completed") continue;
        const point = byDay.get(dayKey(new Date(entry.timestamp)));
        if (point) point[entry.kind] += 1;
      }
      const activity = [...byDay.values()];
      const baseline =
        activity.reduce((s, p) => s + p.video + p.audio, 0) - history.length;
      const completed = history.filter((h) => h.status === "completed").length;
      return {
        totalDownloads: baseline + history.length,
        completed: baseline + completed,
        failed: history.filter((h) => h.status === "failed").length,
        storageBytes: mockDb.library.reduce((s, item) => s + item.sizeBytes, 0),
        activity,
      };
    },
  };
}

const PICKER_FOLDERS = [
  "~/Movies/MediaDock",
  "~/Music/MediaDock",
  "~/Desktop",
  "/Volumes/Media/Downloads",
  DEFAULT_ROOT,
];

/**
 * Browser stand-in for the desktop filesystem bridge. Opening and saving
 * resolve after a short delay; copying uses the real clipboard.
 */
export function createMockFileSystemService(): FileSystemService {
  return {
    async openFile() {
      await delay(300);
      return null;
    },
    async downloadFile() {
      await delay(300);
    },
    async removeFile() {
      await delay(300);
    },
    async saveCompletedFile(_jobId, filename) {
      await delay(300);
      return filename;
    },
    async copyPath(path) {
      await writeClipboardText(path);
    },
    async chooseFolder() {
      await delay(450);
      return PICKER_FOLDERS[0] ?? DEFAULT_ROOT;
    },
    async getFolderName() {
      return PICKER_FOLDERS[0] ?? DEFAULT_ROOT;
    },
  };
}

export function createLocalSettingsService(): SettingsService {
  return {
    async get() {
      return loadSettings();
    },
    async update(next) {
      saveSettings(next);
      return next;
    },
    async reset() {
      saveSettings(DEFAULT_SETTINGS);
      return DEFAULT_SETTINGS;
    },
  };
}
