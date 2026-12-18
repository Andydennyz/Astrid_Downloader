import { Capacitor } from "@capacitor/core";
import { FileTransfer } from "@capacitor/file-transfer";
import { Directory, Filesystem } from "@capacitor/filesystem";
import {
  downloadToDownloads,
  getDownloadUri,
  readNativeClipboardText,
} from "./native-storage.ts";
import type {
  AppServices,
  AudioExtractionService,
  ConnectivityService,
  DownloadService,
  HistoryService,
  LibraryService,
  MediaService,
  SettingsService,
  StatsService,
  VideoTranscodeService,
  VideoCompressionService,
} from "./contracts.ts";
import { getSupabaseSession } from "../lib/supabase.ts";
import { getGuestToken } from "../lib/guest.ts";
import { writeClipboardText } from "../lib/clipboard.ts";
import { ServiceError } from "./errors.ts";
import { extractSharedMediaUrl } from "./shared-media-link.ts";
import {
  clearLocalHistory,
  loadLocalHistory,
  localLibraryFromHistory,
  mergeHistoryEntries,
  mergeLibraryItems,
  rememberLocalHistory,
  removeLocalHistory,
  saveLocalHistory,
} from "./history-storage.ts";
import {
  BROWSER_DOWNLOADS_MODE,
  NATIVE_DOCUMENTS_MODE,
  chooseDownloadDirectory,
  getDeviceRelativePath,
  getMediaDockRelativeDirectory,
  getMediaDockRelativePath,
  getDownloadDirectoryName,
  readDeviceFile,
  removeDeviceFile,
  writeDeviceFile,
} from "./device-storage.ts";
import { createLocalSettingsService } from "./mock/other.ts";
import type {
  DownloadEvent,
  AudioExtractionFormat,
  DownloadJob,
  FormatOption,
  HistoryEntry,
  LibraryItem,
  MediaPlaybackSource,
  MediaInfo,
  OverviewStats,
  Platform,
  VideoUploadSource,
} from "./types.ts";

const DEFAULT_API_BASE = "/api/v1";
const PRODUCTION_API_BASES = [
  "https://astrid-downloader.ethiodeploy.xyz/api/v1",
  "https://astrid-downloader.ethiodeploy.app/api/v1",
] as const;
let selectedProductionApiBase: string | undefined;
const PLATFORM_HOSTS: ReadonlyArray<{
  platform: Platform;
  hosts: readonly string[];
}> = [
  { platform: "youtube", hosts: ["youtube.com", "youtu.be"] },
  { platform: "vimeo", hosts: ["vimeo.com"] },
  { platform: "soundcloud", hosts: ["soundcloud.com"] },
  { platform: "twitch", hosts: ["twitch.tv"] },
  { platform: "bandcamp", hosts: ["bandcamp.com"] },
  { platform: "facebook", hosts: ["facebook.com", "fb.watch"] },
  { platform: "instagram", hosts: ["instagram.com", "instagr.am"] },
  { platform: "pinterest", hosts: ["pinterest.com", "pin.it"] },
  { platform: "tiktok", hosts: ["tiktok.com"] },
  { platform: "x", hosts: ["twitter.com", "x.com"] },
  { platform: "reddit", hosts: ["reddit.com", "redd.it"] },
  { platform: "dailymotion", hosts: ["dailymotion.com", "dai.ly"] },
];

function detectPlatform(host: string): Platform {
  const match = PLATFORM_HOSTS.find(({ hosts }) =>
    hosts.some((domain) => host === domain || host.endsWith(`.${domain}`)),
  );
  return match?.platform ?? "other";
}

function apiBaseCandidates() {
  const value =
    import.meta.env.VITE_API_BASE_URL ?? import.meta.env.VITE_BACKEND_URL;
  const normalized = typeof value === "string" ? value.trim() : "";
  if (
    import.meta.env.DEV &&
    /^https?:\/\/(?:localhost|127\.0\.0\.1):8000(?:\/|$)/i.test(normalized)
  ) {
    return [DEFAULT_API_BASE];
  }
  const productionBase = normalized.replace(/\/+$/, "");
  if (
    productionBase &&
    PRODUCTION_API_BASES.some((apiBase) => apiBase === productionBase)
  ) {
    return [...PRODUCTION_API_BASES];
  }
  if (productionBase && !productionBase.startsWith("/")) {
    return [productionBase];
  }
  if (import.meta.env.DEV) return [productionBase || DEFAULT_API_BASE];
  return [...(productionBase ? [productionBase] : []), ...PRODUCTION_API_BASES];
}

function toApiBaseUrl() {
  const candidates = apiBaseCandidates();
  return (
    candidates.find((apiBase) => apiBase === selectedProductionApiBase) ??
    candidates[0] ??
    DEFAULT_API_BASE
  );
}

function urlFor(path: string, apiBase = toApiBaseUrl()) {
  const base = apiBase.replace(/\/+$/, "");
  const clean = path.replace(/^\/+/, "");
  return `${base}/${clean}`;
}

function withQueryParams(path: string, params: Record<string, string>) {
  const query = new URLSearchParams(params).toString();
  return query ? `${path}?${query}` : path;
}

function unavailableNetworkError() {
  return new ServiceError(
    "NETWORK",
    "The online service is unavailable. Your saved media and history remain available.",
  );
}

async function authHeaders(): Promise<Record<string, string>> {
  if (typeof window === "undefined") return {};
  const session = await getSupabaseSession();
  if (session) return { Authorization: `Bearer ${session.access_token}` };

  const guestToken = getGuestToken();
  return guestToken ? { "X-Guest-Token": guestToken } : {};
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    throw new ServiceError(
      "NETWORK",
      "Connect to the internet to use this online feature.",
    );
  }
  const apiBase = toApiBaseUrl();
  const method = (init.method ?? "GET").toUpperCase();
  const headers = {
    ...(await authHeaders()),
    ...(init.headers ?? {}),
  };
  const requestOptions = {
    ...init,
    headers,
  };
  let response: Response;
  try {
    response = await fetch(urlFor(path, apiBase), requestOptions);
  } catch (error) {
    if (error instanceof TypeError) {
      if (typeof window !== "undefined") {
        const reachable = await probeBackend(apiBase);
        const fallbackBase = toApiBaseUrl();
        if (
          reachable &&
          fallbackBase !== apiBase &&
          (method === "GET" || method === "HEAD")
        ) {
          try {
            response = await fetch(urlFor(path, fallbackBase), requestOptions);
          } catch (retryError) {
            if (!(retryError instanceof TypeError)) throw retryError;
            throw unavailableNetworkError();
          }
        } else {
          throw unavailableNetworkError();
        }
      } else {
        throw unavailableNetworkError();
      }
    } else {
      throw error;
    }
  }

  if (
    [502, 503, 504].includes(response.status) &&
    typeof window !== "undefined"
  ) {
    const reachable = await probeBackend(apiBase);
    const fallbackBase = toApiBaseUrl();
    if (
      reachable &&
      fallbackBase !== apiBase &&
      (method === "GET" || method === "HEAD")
    ) {
      try {
        response = await fetch(urlFor(path, fallbackBase), requestOptions);
      } catch (retryError) {
        if (!(retryError instanceof TypeError)) throw retryError;
        throw unavailableNetworkError();
      }
    }
  }

  if (!response.ok) {
    let detail = "Request failed.";
    try {
      const payload = (await response.json()) as {
        detail?: string;
        message?: string;
      };
      detail = payload.detail ?? payload.message ?? detail;
    } catch {
      detail = response.statusText || detail;
    }
    throw responseServiceError(response.status, path, detail);
  }

  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
}

function formatResponseDetail(detail: unknown) {
  if (typeof detail === "string" && detail.trim()) return detail;
  if (Array.isArray(detail)) {
    const messages = detail
      .map((item) => {
        if (typeof item === "string") return item;
        if (typeof item !== "object" || item === null) return "";
        const validationError = item as Record<string, unknown>;
        const message =
          typeof validationError.msg === "string"
            ? validationError.msg
            : typeof validationError.message === "string"
              ? validationError.message
              : "";
        if (!message) return "";
        const location = Array.isArray(validationError.loc)
          ? validationError.loc.join(".")
          : "";
        return location ? `${location}: ${message}` : message;
      })
      .filter(Boolean);
    if (messages.length > 0) return messages.join("; ");
  } else if (typeof detail === "object" && detail !== null) {
    const errorDetail = detail as Record<string, unknown>;
    if (typeof errorDetail.message === "string") return errorDetail.message;
    if (typeof errorDetail.msg === "string") return errorDetail.msg;
  }
  return "Request failed.";
}

function responseServiceError(status: number, path: string, detail: unknown) {
  let message = formatResponseDetail(detail);
  if (status === 401) {
    message =
      "Your session is missing or expired. Refresh the page or sign in again.";
  } else if (status === 404 && path === "device-media/hls") {
    message =
      "Device-storage HLS streaming is not available on this backend yet. Deploy the backend version with POST /api/v1/device-media/hls, then try again.";
  }
  const code =
    status === 404
      ? "NOT_FOUND"
      : status === 401 ||
          status === 403 ||
          status === 409 ||
          status === 413 ||
          status === 415
        ? "INVALID_STATE"
        : status === 422 && path === "media/analyze"
          ? "INVALID_URL"
          : status >= 500
            ? "UNAVAILABLE"
            : "NETWORK";
  return new ServiceError(code, message);
}

async function probeBackend(failedApiBase?: string) {
  if (
    typeof window === "undefined" ||
    (typeof navigator !== "undefined" && !navigator.onLine)
  ) {
    return false;
  }
  const candidates = apiBaseCandidates();
  const probeOrder = failedApiBase
    ? [
        ...candidates.filter((apiBase) => apiBase !== failedApiBase),
        failedApiBase,
      ]
    : candidates;
  for (const apiBase of probeOrder) {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 5000);
    try {
      const response = await fetch(urlFor("health", apiBase), {
        cache: "no-store",
        signal: controller.signal,
      });
      if (response.ok || response.status === 429) {
        selectedProductionApiBase = apiBase;
        return true;
      }
    } catch {
      // Try the next configured backend when this host is unreachable.
    } finally {
      window.clearTimeout(timeout);
    }
  }
  selectedProductionApiBase = candidates[0];
  return false;
}

function createHttpConnectivityService(): ConnectivityService {
  return {
    checkBackend: () => probeBackend(),
  };
}

function isBackendUnavailable(error: unknown) {
  return (
    error instanceof ServiceError &&
    (error.code === "NETWORK" ||
      error.code === "UNAVAILABLE" ||
      error.code === "INVALID_STATE")
  );
}

function normalizeMediaInfo(raw: Record<string, unknown>): MediaInfo {
  return {
    id: String(raw["id"] ?? ""),
    sourceUrl: String(raw["sourceUrl"] ?? ""),
    platform: String(raw["platform"] ?? "other") as MediaInfo["platform"],
    title: String(raw["title"] ?? "Untitled"),
    creator: String(raw["creator"] ?? "Unknown creator"),
    durationSec: Number(raw["durationSec"] ?? 0),
    thumbnailUrl: String(raw["thumbnailUrl"] ?? ""),
    uploadedAt: String(raw["uploadedAt"] ?? new Date().toISOString()),
    description:
      typeof raw["description"] === "string" ? raw["description"] : undefined,
    formats: Array.isArray(raw["formats"])
      ? (raw["formats"] as FormatOption[])
      : [],
  };
}

function normalizeDownloadJob(raw: Record<string, unknown>): DownloadJob {
  const request =
    typeof raw["request"] === "object" && raw["request"] !== null
      ? (raw["request"] as Record<string, unknown>)
      : {};
  return {
    id: String(raw["id"] ?? ""),
    request: {
      sourceUrl: String(request["sourceUrl"] ?? ""),
      title: String(request["title"] ?? ""),
      creator: String(request["creator"] ?? ""),
      thumbnailUrl: String(request["thumbnailUrl"] ?? ""),
      durationSec: Number(request["durationSec"] ?? 0),
      selection: (request[
        "selection"
      ] as DownloadJob["request"]["selection"]) ?? {
        mode: "video",
        videoQuality: "best",
        audioFormat: "best",
        container: "mp4",
      },
      filename:
        typeof request["filename"] === "string"
          ? request["filename"]
          : undefined,
      destination: String(request["destination"] ?? ""),
    },
    kind: String(raw["kind"] ?? "video") as DownloadJob["kind"],
    extension: String(raw["extension"] ?? "mp4") as DownloadJob["extension"],
    qualityLabel: String(raw["qualityLabel"] ?? "best"),
    priority: raw["priority"]
      ? (String(raw["priority"]) as DownloadJob["priority"])
      : undefined,
    status: String(raw["status"] ?? "queued") as DownloadJob["status"],
    progress: Number(raw["progress"] ?? 0),
    downloadedBytes: Number(raw["downloadedBytes"] ?? 0),
    totalBytes:
      raw["totalBytes"] === null || typeof raw["totalBytes"] === "undefined"
        ? null
        : Number(raw["totalBytes"]),
    speedBps:
      raw["speedBps"] === null || typeof raw["speedBps"] === "undefined"
        ? null
        : Number(raw["speedBps"]),
    etaSec:
      raw["etaSec"] === null || typeof raw["etaSec"] === "undefined"
        ? null
        : Number(raw["etaSec"]),
    error: typeof raw["error"] === "string" ? raw["error"] : undefined,
    createdAt: String(raw["createdAt"] ?? new Date().toISOString()),
    completedAt:
      typeof raw["completedAt"] === "string" ? raw["completedAt"] : undefined,
    filePath: typeof raw["filePath"] === "string" ? raw["filePath"] : undefined,
  };
}

function normalizeHistoryEntry(raw: Record<string, unknown>): HistoryEntry {
  return {
    id: String(raw["id"] ?? ""),
    title: String(raw["title"] ?? ""),
    creator: String(raw["creator"] ?? ""),
    thumbnailUrl: String(raw["thumbnailUrl"] ?? ""),
    sourceUrl: String(raw["sourceUrl"] ?? ""),
    platform: String(raw["platform"] ?? "other") as HistoryEntry["platform"],
    kind: String(raw["kind"] ?? "video") as HistoryEntry["kind"],
    status: String(raw["status"] ?? "completed") as HistoryEntry["status"],
    durationSec: Number(raw["durationSec"] ?? 0),
    extension: String(raw["extension"] ?? "mp4") as HistoryEntry["extension"],
    qualityLabel: String(raw["qualityLabel"] ?? "best"),
    sizeBytes:
      typeof raw["sizeBytes"] === "number" ? raw["sizeBytes"] : undefined,
    filePath: typeof raw["filePath"] === "string" ? raw["filePath"] : undefined,
    libraryId:
      typeof raw["libraryId"] === "string" ? raw["libraryId"] : undefined,
    filename: typeof raw["filename"] === "string" ? raw["filename"] : undefined,
    error: typeof raw["error"] === "string" ? raw["error"] : undefined,
    timestamp: String(raw["timestamp"] ?? new Date().toISOString()),
  };
}

function normalizeLibraryItem(raw: Record<string, unknown>): LibraryItem {
  const videoThumbnails = Array.isArray(raw["videoThumbnails"])
    ? raw["videoThumbnails"].flatMap((thumbnail) => {
        if (
          !thumbnail ||
          typeof thumbnail !== "object" ||
          !("ticket" in thumbnail) ||
          typeof thumbnail.ticket !== "string"
        ) {
          return [];
        }
        return [
          {
            url: urlFor(
              `files/thumbnails/${encodeURIComponent(thumbnail.ticket)}`,
            ),
            timeSec:
              typeof thumbnail.timeSec === "number" ? thumbnail.timeSec : 0,
          },
        ];
      })
    : [];
  const thumbnailUrl = String(raw["thumbnailUrl"] ?? "");
  const thumbnailGenerationStatus = [
    "pending",
    "processing",
    "ready",
    "failed",
  ].includes(String(raw["thumbnailGenerationStatus"]))
    ? (String(
        raw["thumbnailGenerationStatus"],
      ) as LibraryItem["thumbnailGenerationStatus"])
    : undefined;
  return {
    id: String(raw["id"] ?? ""),
    kind: String(raw["kind"] ?? "video") as LibraryItem["kind"],
    filename: String(raw["filename"] ?? ""),
    title: String(raw["title"] ?? ""),
    creator: String(raw["creator"] ?? ""),
    thumbnailUrl: thumbnailUrl.startsWith("/files/")
      ? urlFor(thumbnailUrl)
      : thumbnailUrl,
    videoThumbnails,
    thumbnailGenerationStatus,
    extension: String(raw["extension"] ?? "mp4") as LibraryItem["extension"],
    qualityLabel: String(raw["qualityLabel"] ?? "best"),
    height: typeof raw["height"] === "number" ? raw["height"] : undefined,
    audioBitrateKbps:
      typeof raw["audioBitrateKbps"] === "number"
        ? raw["audioBitrateKbps"]
        : undefined,
    durationSec: Number(raw["durationSec"] ?? 0),
    sizeBytes: Number(raw["sizeBytes"] ?? 0),
    downloadedAt: String(raw["downloadedAt"] ?? new Date().toISOString()),
    filePath: String(raw["filePath"] ?? ""),
    sourceUrl: String(raw["sourceUrl"] ?? ""),
    platform: String(raw["platform"] ?? "other") as LibraryItem["platform"],
  };
}

function normalizeOverviewStats(raw: Record<string, unknown>): OverviewStats {
  const activity = Array.isArray(raw["activity"])
    ? (raw["activity"] as Array<Record<string, unknown>>)
    : [];
  return {
    totalDownloads: Number(raw["totalDownloads"] ?? 0),
    completed: Number(raw["completed"] ?? 0),
    failed: Number(raw["failed"] ?? 0),
    storageBytes: Number(raw["storageBytes"] ?? 0),
    storageQuotaBytes:
      typeof raw["storageQuotaBytes"] === "number"
        ? raw["storageQuotaBytes"]
        : null,
    storageRemainingBytes:
      typeof raw["storageRemainingBytes"] === "number"
        ? raw["storageRemainingBytes"]
        : null,
    storageDiskFreeBytes:
      typeof raw["storageDiskFreeBytes"] === "number"
        ? raw["storageDiskFreeBytes"]
        : undefined,
    activity: activity.map((point) => ({
      date: String(point["date"] ?? ""),
      video: Number(point["video"] ?? 0),
      audio: Number(point["audio"] ?? 0),
    })),
  };
}

function createHttpMediaService(): MediaService {
  return {
    validateUrl(url) {
      const value = url.trim();
      if (!value)
        return { valid: false, reason: "Paste a link to get started." };
      try {
        const parsed = new URL(
          value.startsWith("http://") || value.startsWith("https://")
            ? value
            : `https://${value}`,
        );
        if (!/https?:/.test(parsed.protocol)) {
          return {
            valid: false,
            reason: "Only web links (http or https) are supported.",
          };
        }
        const host = parsed.hostname.replace(/^www\./, "").toLowerCase();
        const platform = detectPlatform(host);
        return { valid: true, platform } as const;
      } catch {
        return { valid: false, reason: "That doesn't look like a valid link." };
      }
    },
    async analyze(url) {
      const payload = await request<Record<string, unknown>>("media/analyze", {
        method: "POST",
        body: JSON.stringify({ url }),
        headers: { "Content-Type": "application/json" },
      });
      return normalizeMediaInfo(payload);
    },
    async getFormats(mediaId) {
      const payload = await request<Array<Record<string, unknown>>>(
        `media/${encodeURIComponent(mediaId)}/formats`,
      );
      return payload as FormatOption[];
    },
    async getPlaybackSource(mediaId, kind) {
      const payload = await request<{
        ticket: string;
        title: string;
        element: "audio" | "video";
        isHls: boolean;
      }>(`media/${encodeURIComponent(mediaId)}/preview`, {
        method: "POST",
        body: JSON.stringify({ kind }),
        headers: { "Content-Type": "application/json" },
      });
      return {
        url: urlFor(
          `media/preview-stream/${encodeURIComponent(payload.ticket)}`,
        ),
        title: payload.title,
        element: payload.element,
        isHls: payload.isHls,
      };
    },
  };
}

function createHttpDownloadService(): DownloadService {
  const emit = async (listener: (event: DownloadEvent) => void) => {
    try {
      const jobs = await request<Array<Record<string, unknown>>>("downloads");
      for (const job of jobs) {
        listener({ type: "job.updated", job: normalizeDownloadJob(job) });
      }
    } catch {
      // Ignore polling failures while the backend is restarting.
    }
  };

  return {
    async list() {
      const payload =
        await request<Array<Record<string, unknown>>>("downloads");
      return payload.map((item) => normalizeDownloadJob(item));
    },
    async start(downloadRequest) {
      const payload = await request<Record<string, unknown>>("downloads", {
        method: "POST",
        body: JSON.stringify(downloadRequest),
        headers: { "Content-Type": "application/json" },
      });
      return normalizeDownloadJob(payload);
    },
    async pause(jobId) {
      const payload = await request<Record<string, unknown>>(
        `downloads/${encodeURIComponent(jobId)}/pause`,
        {
          method: "POST",
        },
      );
      return normalizeDownloadJob(payload);
    },
    async resume(jobId) {
      const payload = await request<Record<string, unknown>>(
        `downloads/${encodeURIComponent(jobId)}/resume`,
        {
          method: "POST",
        },
      );
      return normalizeDownloadJob(payload);
    },
    async cancel(jobId) {
      const payload = await request<Record<string, unknown>>(
        `downloads/${encodeURIComponent(jobId)}/cancel`,
        {
          method: "POST",
        },
      );
      return normalizeDownloadJob(payload);
    },
    async retry(jobId) {
      const payload = await request<Record<string, unknown>>(
        `downloads/${encodeURIComponent(jobId)}/retry`,
        {
          method: "POST",
        },
      );
      return normalizeDownloadJob(payload);
    },
    async remove(jobId) {
      await request(`downloads/${encodeURIComponent(jobId)}`, {
        method: "DELETE",
      });
    },
    async getProgress(jobId) {
      try {
        const payload = await request<Record<string, unknown>>(
          `downloads/${encodeURIComponent(jobId)}`,
        );
        return normalizeDownloadJob(payload);
      } catch (error) {
        if (error instanceof ServiceError && error.code === "NOT_FOUND")
          return null;
        throw error;
      }
    },
    subscribe(listener) {
      if (typeof window === "undefined") return () => undefined;
      const interval = window.setInterval(() => {
        void emit(listener);
      }, 2500);
      void emit(listener);
      return () => window.clearInterval(interval);
    },
    setMaxConcurrent() {
      return undefined;
    },
  };
}

async function uploadMediaJob(
  endpoint: string,
  file: VideoUploadSource,
  operationHeaders: Record<string, string>,
  onProgress: (progress: number) => void,
  mediaLabel: string,
): Promise<DownloadJob> {
  if (file.kind === "device") {
    return uploadLibraryJob(
      endpoint,
      file.uri,
      undefined,
      {},
      onProgress,
      mediaLabel,
      operationHeaders,
      file.filename,
    );
  }

  if (typeof XMLHttpRequest === "undefined") {
    throw new ServiceError(
      "UNAVAILABLE",
      `${mediaLabel} uploads are only available in a browser or the MediaDock app.`,
    );
  }

  const headers = await authHeaders();
  return await new Promise<DownloadJob>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", urlFor(endpoint));
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.setRequestHeader(
      "X-MediaDock-Filename",
      encodeURIComponent(file.filename),
    );
    for (const [name, value] of Object.entries(operationHeaders)) {
      xhr.setRequestHeader(name, value);
    }
    for (const [name, value] of Object.entries(headers)) {
      xhr.setRequestHeader(name, value);
    }
    xhr.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable) {
        onProgress(Math.min(1, event.loaded / event.total));
      }
    });
    xhr.addEventListener("load", () => {
      if (xhr.status < 200 || xhr.status >= 300) {
        let detail = xhr.statusText || `${mediaLabel} upload failed.`;
        try {
          const payload = JSON.parse(xhr.responseText) as {
            detail?: string;
            message?: string;
          };
          detail = payload.detail ?? payload.message ?? detail;
        } catch {
          // Keep the HTTP status text if the response is not JSON.
        }
        reject(responseServiceError(xhr.status, endpoint, detail));
        return;
      }

      try {
        resolve(
          normalizeDownloadJob(
            JSON.parse(xhr.responseText) as Record<string, unknown>,
          ),
        );
      } catch {
        reject(
          new ServiceError(
            "UNAVAILABLE",
            "The server returned an invalid media processing job.",
          ),
        );
      }
    });
    xhr.addEventListener("error", () => {
      reject(
        new ServiceError(
          "NETWORK",
          `The ${mediaLabel.toLowerCase()} upload was interrupted. Check your connection and try again.`,
        ),
      );
    });
    xhr.addEventListener("abort", () => {
      reject(
        new ServiceError(
          "NETWORK",
          `The ${mediaLabel.toLowerCase()} upload was cancelled before it finished.`,
        ),
      );
    });
    xhr.send(file.file);
  });
}

function createHttpVideoTranscodeService(): VideoTranscodeService {
  return {
    upload: (file, targetHeight, onProgress) =>
      uploadMediaJob(
        "transcodes",
        file,
        { "X-MediaDock-Target-Height": String(targetHeight) },
        onProgress,
        "Video",
      ),
  };
}

function createHttpVideoCompressionService(): VideoCompressionService {
  return {
    upload: (file, onProgress) =>
      uploadMediaJob("compressions", file, {}, onProgress, "Video compression"),
  };
}

function createHttpAudioExtractionService(): AudioExtractionService {
  return {
    upload: (file, outputFormat: AudioExtractionFormat, onProgress) =>
      uploadMediaJob(
        "audio-extractions",
        file,
        { "X-MediaDock-Audio-Format": outputFormat },
        onProgress,
        "Audio extraction",
      ),
  };
}

async function uploadLibraryJob(
  endpoint: string,
  path: string,
  blob: File | undefined,
  params: Record<string, string>,
  onProgress: (progress: number) => void,
  actionLabel: string,
  operationHeaders: Record<string, string> = {},
  filename?: string,
): Promise<DownloadJob> {
  const url = urlFor(endpoint);
  const headers = {
    ...(await authHeaders()),
    ...operationHeaders,
    ...(filename
      ? { "X-MediaDock-Filename": encodeURIComponent(filename) }
      : {}),
  };
  const listener = await FileTransfer.addListener("progress", (event) => {
    if (
      event.type === "upload" &&
      event.url.startsWith(url) &&
      event.lengthComputable &&
      event.contentLength > 0
    ) {
      onProgress(Math.min(1, event.bytes / event.contentLength));
    }
  });
  let result: Awaited<ReturnType<typeof FileTransfer.uploadFile>>;
  try {
    result = await FileTransfer.uploadFile({
      url,
      params,
      path,
      blob,
      headers,
      fileKey: "file",
      progress: true,
    });
  } catch (error) {
    if (
      typeof error === "object" &&
      error !== null &&
      "data" in error &&
      typeof error.data === "object" &&
      error.data !== null
    ) {
      const failure = error.data as {
        httpStatus?: unknown;
        body?: unknown;
      };
      if (typeof failure.httpStatus === "number") {
        let detail = `${actionLabel} upload failed.`;
        if (typeof failure.body === "string" && failure.body) {
          try {
            const payload = JSON.parse(failure.body) as {
              detail?: string;
              message?: string;
            };
            detail = payload.detail ?? payload.message ?? failure.body;
          } catch {
            detail = failure.body;
          }
        }
        throw responseServiceError(failure.httpStatus, endpoint, detail);
      }
    }
    throw error;
  } finally {
    await listener.remove();
  }

  const responseStatus = Number(result.responseCode);
  if (!Number.isInteger(responseStatus)) {
    throw new ServiceError(
      "UNAVAILABLE",
      `The server returned an invalid response for ${actionLabel.toLowerCase()}.`,
    );
  }
  if (responseStatus < 200 || responseStatus >= 300) {
    let detail = `${actionLabel} upload failed.`;
    try {
      const payload = JSON.parse(result.response ?? "") as {
        detail?: string;
        message?: string;
      };
      detail = payload.detail ?? payload.message ?? detail;
    } catch {
      if (result.response) detail = result.response;
    }
    throw responseServiceError(responseStatus, endpoint, detail);
  }
  try {
    return normalizeDownloadJob(
      JSON.parse(result.response ?? "") as Record<string, unknown>,
    );
  } catch {
    throw new ServiceError(
      "UNAVAILABLE",
      `The server returned an invalid ${actionLabel.toLowerCase()} job.`,
    );
  }
}

function createHttpLibraryService(): LibraryService {
  return {
    async list(query) {
      const params = new URLSearchParams();
      if (query?.kind) params.set("kind", query.kind);
      if (query?.search) params.set("search", query.search);
      const suffix = params.size ? `?${params.toString()}` : "";
      const localHistory = loadLocalHistory();
      let items: LibraryItem[];
      try {
        const payload = await request<Array<Record<string, unknown>>>(
          `library${suffix}`,
        );
        const remoteItems = payload.map((item) => normalizeLibraryItem(item));
        if (Capacitor.getPlatform() === "android") {
          const historyPayload =
            await request<Array<Record<string, unknown>>>("history");
          const history = mergeHistoryEntries(
            historyPayload.map((item) => normalizeHistoryEntry(item)),
            localHistory,
          );
          saveLocalHistory(history);
          items = mergeLibraryItems(
            remoteItems,
            localLibraryFromHistory(history),
          );
        } else {
          items = mergeLibraryItems(
            remoteItems,
            localLibraryFromHistory(localHistory),
          );
        }
      } catch (error) {
        if (!isBackendUnavailable(error)) throw error;
        items = localLibraryFromHistory(localHistory);
      }
      const normalizedSearch = query?.search?.trim().toLowerCase();
      return items.filter(
        (item) =>
          (!query?.kind || item.kind === query.kind) &&
          (!normalizedSearch ||
            `${item.title} ${item.creator} ${item.filename}`
              .toLowerCase()
              .includes(normalizedSearch)),
      );
    },
    async regenerateThumbnails(itemId, filename) {
      const endpoint = `library/${encodeURIComponent(itemId)}/thumbnails`;
      const url = urlFor(endpoint);
      const headers = await authHeaders();
      let result: Awaited<ReturnType<typeof FileTransfer.uploadFile>>;
      if (Capacitor.getPlatform() === "android") {
        const nativeFile = await getDownloadUri({
          relativePath: getMediaDockRelativePath(filename)
            .split("/")
            .slice(1)
            .join("/"),
        });
        result = await FileTransfer.uploadFile({
          url,
          path: nativeFile.uri,
          headers,
          fileKey: "file",
        });
      } else {
        if (Capacitor.isNativePlatform()) {
          throw new ServiceError(
            "UNAVAILABLE",
            "Video preview re-uploads are currently available on Android and the web.",
          );
        }
        const file = await readDeviceFile(filename);
        if (!file) {
          throw new ServiceError(
            "NOT_FOUND",
            "This video is no longer in the selected download folder.",
          );
        }
        result = await FileTransfer.uploadFile({
          url,
          path: filename,
          blob: file,
          headers,
          fileKey: "file",
        });
      }

      const responseStatus = Number(result.responseCode);
      if (!Number.isInteger(responseStatus)) {
        throw new ServiceError(
          "UNAVAILABLE",
          "The server returned an invalid response for video preview generation.",
        );
      }
      if (responseStatus < 200 || responseStatus >= 300) {
        let detail = "The video could not be uploaded for preview generation.";
        try {
          const payload = JSON.parse(result.response ?? "") as {
            detail?: string;
            message?: string;
          };
          detail = payload.detail ?? payload.message ?? detail;
        } catch {
          if (result.response) detail = result.response;
        }
        throw responseServiceError(responseStatus, endpoint, detail);
      }
    },
    async createGif(item, startTimeSec, clipDurationSec, onProgress) {
      const params = {
        startTimeSec: String(startTimeSec),
        clipDurationSec: String(clipDurationSec),
      };
      const endpoint = withQueryParams(
        `library/${encodeURIComponent(item.id)}/gifs`,
        params,
      );
      let path = item.filename;
      let blob: File | undefined;
      if (Capacitor.getPlatform() === "android") {
        const nativeFile = await getDownloadUri({
          relativePath: getMediaDockRelativePath(item.filename)
            .split("/")
            .slice(1)
            .join("/"),
        });
        path = nativeFile.uri;
      } else {
        if (Capacitor.isNativePlatform()) {
          throw new ServiceError(
            "UNAVAILABLE",
            "GIF creation is currently available on Android and the web.",
          );
        }
        const file = await readDeviceFile(item.filename);
        if (!file) {
          throw new ServiceError(
            "NOT_FOUND",
            "This video is no longer in the selected download folder.",
          );
        }
        blob = file;
      }

      return uploadLibraryJob(endpoint, path, blob, {}, onProgress, "GIF");
    },
    async createGifFromDevice(item, startTimeSec, clipDurationSec, onProgress) {
      if (Capacitor.getPlatform() !== "android") {
        throw new ServiceError(
          "UNAVAILABLE",
          "Selecting a video from device storage is currently available in the Android app.",
        );
      }
      const params = {
        startTimeSec: String(startTimeSec),
        clipDurationSec: String(clipDurationSec),
        sourceDurationSec: String(item.durationSec),
      };
      return uploadLibraryJob(
        withQueryParams("gifs", params),
        item.uri,
        undefined,
        {},
        onProgress,
        "GIF",
        {},
        item.filename,
      );
    },
    async prepareHls(item, onProgress) {
      if (item.filePath) {
        const payload = await request<Record<string, unknown>>(
          `library/${encodeURIComponent(item.id)}/hls`,
          { method: "POST" },
        );
        return normalizeDownloadJob(payload);
      }

      const endpoint = `library/${encodeURIComponent(item.id)}/hls-upload`;
      let path = item.filename;
      let blob: File | undefined;
      if (Capacitor.getPlatform() === "android") {
        const nativeFile = await getDownloadUri({
          relativePath: getMediaDockRelativePath(item.filename)
            .split("/")
            .slice(1)
            .join("/"),
        });
        path = nativeFile.uri;
      } else {
        if (Capacitor.isNativePlatform()) {
          throw new ServiceError(
            "UNAVAILABLE",
            "HLS preparation uploads are currently available on Android and the web.",
          );
        }
        const file = await readDeviceFile(item.filename);
        if (!file) {
          throw new ServiceError(
            "NOT_FOUND",
            "This video is no longer in the selected download folder.",
          );
        }
        blob = file;
      }
      return uploadLibraryJob(endpoint, path, blob, {}, onProgress, "HLS");
    },
    async prepareHlsFromDevice(item, onProgress) {
      if (Capacitor.getPlatform() !== "android") {
        throw new ServiceError(
          "UNAVAILABLE",
          "Selecting a video from device storage for HLS is available in the Android app.",
        );
      }
      return uploadLibraryJob(
        "device-media/hls",
        item.uri,
        undefined,
        {
          filename: item.filename,
          title: item.title,
          creator: item.creator,
          durationSec: String(item.durationSec),
        },
        onProgress,
        "HLS",
      );
    },
    async getHlsPlaybackSource(itemId) {
      const payload = await request<{ ticket: string; title: string }>(
        `library/${encodeURIComponent(itemId)}/hls-session`,
        { method: "POST" },
      );
      return {
        url: urlFor(`hls/${encodeURIComponent(payload.ticket)}/master.m3u8`),
        title: payload.title,
        element: "video",
        isHls: true,
      };
    },
    async remove(itemId) {
      await request(`library/${encodeURIComponent(itemId)}`, {
        method: "DELETE",
      });
      if (itemId.startsWith("lib_")) {
        removeLocalHistory(`hist_${itemId.slice("lib_".length)}`);
      }
    },
    subscribe() {
      return () => undefined;
    },
  };
}

function createHttpHistoryService(): HistoryService {
  return {
    async list() {
      const localEntries = loadLocalHistory();
      try {
        const payload =
          await request<Array<Record<string, unknown>>>("history");
        const remoteEntries = payload.map((item) =>
          normalizeHistoryEntry(item),
        );
        const entries = mergeHistoryEntries(remoteEntries, localEntries);
        saveLocalHistory(entries);
        return entries;
      } catch (error) {
        if (!isBackendUnavailable(error)) throw error;
        return localEntries;
      }
    },
    async remember(entry) {
      rememberLocalHistory(entry);
    },
    async remove(entryId) {
      try {
        await request(`history/${encodeURIComponent(entryId)}`, {
          method: "DELETE",
        });
      } catch (error) {
        if (!(error instanceof ServiceError) || error.code !== "NOT_FOUND") {
          throw error;
        }
      }
      removeLocalHistory(entryId);
    },
    async clear() {
      await request("history", { method: "DELETE" });
      clearLocalHistory();
    },
    subscribe() {
      return () => undefined;
    },
  };
}

function createHttpStatsService(): StatsService {
  return {
    async getOverview(days) {
      const localHistory = loadLocalHistory();
      const localLibrary = localLibraryFromHistory(localHistory);
      let stats: OverviewStats;
      try {
        const payload = await request<Record<string, unknown>>(
          `stats/overview?days=${days}`,
        );
        stats = normalizeOverviewStats(payload);

        const [historyPayload, libraryPayload] = await Promise.all([
          request<Array<Record<string, unknown>>>("history"),
          request<Array<Record<string, unknown>>>("library"),
        ]);
        const history = mergeHistoryEntries(
          historyPayload.map((item) => normalizeHistoryEntry(item)),
          localHistory,
        );
        saveLocalHistory(history);
        const library = mergeLibraryItems(
          libraryPayload.map((item) => normalizeLibraryItem(item)),
          localLibraryFromHistory(history),
        );

        return withLocalHistoryStats(stats, history, library, days);
      } catch (error) {
        if (!isBackendUnavailable(error)) throw error;
        return withLocalHistoryStats(
          {
            totalDownloads: 0,
            completed: 0,
            failed: 0,
            storageBytes: 0,
            activity: [],
          },
          localHistory,
          localLibrary,
          days,
        );
      }
    },
  };
}

function withLocalHistoryStats(
  stats: OverviewStats,
  history: HistoryEntry[],
  library: LibraryItem[],
  days: number,
): OverviewStats {
  const today = new Date();
  const todayUtc = Date.UTC(
    today.getUTCFullYear(),
    today.getUTCMonth(),
    today.getUTCDate(),
  );
  const startUtc = todayUtc - (days - 1) * 24 * 60 * 60 * 1000;
  const dailyCounts = new Map<string, { video: number; audio: number }>();
  let totalDownloads = 0;
  let completed = 0;
  let failed = 0;
  for (const entry of history) {
    const timestamp = new Date(entry.timestamp).getTime();
    if (
      !Number.isFinite(timestamp) ||
      timestamp < startUtc ||
      timestamp >= todayUtc + 24 * 60 * 60 * 1000
    ) {
      continue;
    }
    totalDownloads += 1;
    if (entry.status === "completed") completed += 1;
    if (entry.status === "failed") failed += 1;
    const date = new Date(timestamp).toISOString().slice(0, 10);
    const counts = dailyCounts.get(date) ?? { video: 0, audio: 0 };
    counts[entry.kind] += 1;
    dailyCounts.set(date, counts);
  }
  const activity = Array.from({ length: days }, (_, offset) => {
    const date = new Date(startUtc + offset * 24 * 60 * 60 * 1000)
      .toISOString()
      .slice(0, 10);
    return { date, ...(dailyCounts.get(date) ?? { video: 0, audio: 0 }) };
  });

  return {
    ...stats,
    totalDownloads,
    completed,
    failed,
    storageBytes: library.reduce((total, item) => total + item.sizeBytes, 0),
    activity,
  };
}

const MEDIA_MIME_TYPES: Record<string, string> = {
  aac: "audio/aac",
  flac: "audio/flac",
  m4a: "audio/mp4",
  mp3: "audio/mpeg",
  oga: "audio/ogg",
  ogg: "audio/ogg",
  opus: "audio/ogg",
  wav: "audio/wav",
  webm: "video/webm",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  mkv: "video/x-matroska",
  ogv: "video/ogg",
};

function mediaMimeType(filename: string, fallback = "") {
  const extension = filename.split(".").pop()?.toLowerCase() ?? "";
  return (
    MEDIA_MIME_TYPES[extension] ?? (fallback || "application/octet-stream")
  );
}

function playbackSource(
  url: string,
  filename: string,
  isObjectUrl = false,
): MediaPlaybackSource {
  const extension = filename.split(".").pop()?.toLowerCase() ?? "";
  return {
    url,
    title: filename.replace(/\\/g, "/").split("/").pop() ?? filename,
    element: mediaMimeType(filename).startsWith("audio/") ? "audio" : "video",
    isHls: extension === "m3u8",
    isObjectUrl,
  };
}

function isMissingSavedMediaError(error: unknown) {
  return (
    error instanceof Error &&
    error.message === "The saved MediaDock file was not found."
  );
}

function clickDownloadLink(href: string, filename: string) {
  if (typeof document === "undefined") {
    throw new ServiceError(
      "UNAVAILABLE",
      "Files can only be downloaded from a browser.",
    );
  }
  const link = document.createElement("a");
  link.href = href;
  link.download = filename.replace(/\\/g, "/").split("/").pop() ?? filename;
  link.hidden = true;
  document.body.append(link);
  try {
    link.click();
  } finally {
    link.remove();
  }
}

async function saveCompletedFileToDevice(
  jobId: string,
  filename: string,
  serverPath: string,
  destination?: string,
): Promise<string> {
  if (typeof document === "undefined") {
    throw new ServiceError(
      "UNAVAILABLE",
      "Files can only be saved from a browser.",
    );
  }
  const { ticket } = await request<{ ticket: string }>(
    "files/download-session",
    {
      method: "POST",
      body: JSON.stringify({ path: serverPath }),
      headers: { "Content-Type": "application/json" },
    },
  );
  const downloadUrl = urlFor(`files/open/${encodeURIComponent(ticket)}`);
  const downloadMode = await getDownloadDirectoryName();
  if (downloadMode === BROWSER_DOWNLOADS_MODE) {
    clickDownloadLink(downloadUrl, filename);
    return filename;
  }

  if (Capacitor.isNativePlatform() || downloadMode === NATIVE_DOCUMENTS_MODE) {
    const isAndroid = Capacitor.getPlatform() === "android";
    const relativePath = isAndroid
      ? getMediaDockRelativePath(filename, destination)
      : getDeviceRelativePath(filename, destination);
    if (isAndroid) {
      await downloadToDownloads({
        url: downloadUrl,
        filename: relativePath.split("/").pop() ?? filename,
        relativeDirectory: getMediaDockRelativeDirectory(filename, destination),
      });
    } else {
      const parentPath = relativePath.split("/").slice(0, -1).join("/");
      if (parentPath) {
        await Filesystem.mkdir({
          directory: Directory.Documents,
          path: parentPath,
          recursive: true,
        });
      }
      const file = await Filesystem.getUri({
        directory: Directory.Documents,
        path: relativePath,
      });
      await FileTransfer.downloadFile({ url: downloadUrl, path: file.uri });
    }
    await request(`downloads/${encodeURIComponent(jobId)}/device-saved`, {
      method: "POST",
      body: JSON.stringify({ filename: relativePath }),
      headers: { "Content-Type": "application/json" },
    });
    return relativePath;
  }

  const response = await fetch(downloadUrl);
  if (!response.ok || !response.body) {
    throw new ServiceError(
      "UNAVAILABLE",
      `The backend could not stream this media file (${response.status}).`,
    );
  }
  const actualFilename = await writeDeviceFile(
    jobId,
    filename,
    response.body,
    destination,
  );
  await request(`downloads/${encodeURIComponent(jobId)}/device-saved`, {
    method: "POST",
    body: JSON.stringify({ filename: actualFilename }),
    headers: { "Content-Type": "application/json" },
  });
  return actualFilename;
}

export function createHttpServices(): AppServices {
  const media = createHttpMediaService();

  return {
    media,
    clipboard: {
      readText: async () => {
        if (Capacitor.getPlatform() === "android") {
          return readNativeClipboardText();
        }
        if (typeof navigator === "undefined" || !navigator.clipboard) {
          throw new ServiceError(
            "CLIPBOARD_UNAVAILABLE",
            "Automatic clipboard reading is unavailable here. Focus the link field and use your device's Paste command.",
          );
        }
        return navigator.clipboard.readText();
      },
      writeText: async (text) => {
        try {
          await writeClipboardText(text);
        } catch (error) {
          throw new ServiceError(
            "CLIPBOARD_UNAVAILABLE",
            error instanceof Error
              ? error.message
              : "Could not write to clipboard.",
          );
        }
      },
      readSupportedUrl: async () => {
        try {
          const text = await (Capacitor.getPlatform() === "android"
            ? readNativeClipboardText()
            : typeof navigator !== "undefined" && navigator.clipboard
              ? navigator.clipboard.readText()
              : Promise.resolve(""));
          return extractSharedMediaUrl(
            text,
            (url) => media.validateUrl(url).valid,
          );
        } catch {
          return null;
        }
      },
    },
    downloads: createHttpDownloadService(),
    videoTranscodes: createHttpVideoTranscodeService(),
    videoCompressions: createHttpVideoCompressionService(),
    audioExtractions: createHttpAudioExtractionService(),
    library: createHttpLibraryService(),
    history: createHttpHistoryService(),
    stats: createHttpStatsService(),
    connectivity: createHttpConnectivityService(),
    fileSystem: {
      openFile: async (_itemId, filename, serverPath) => {
        if (typeof window === "undefined") {
          throw new ServiceError(
            "UNAVAILABLE",
            "Files can only be opened in a browser.",
          );
        }
        try {
          if (!serverPath) {
            if (Capacitor.isNativePlatform()) {
              const isAndroid = Capacitor.getPlatform() === "android";
              let file: { uri: string };
              try {
                file = isAndroid
                  ? await getDownloadUri({
                      relativePath: getMediaDockRelativePath(filename)
                        .split("/")
                        .slice(1)
                        .join("/"),
                    })
                  : await Filesystem.getUri({
                      directory: Directory.Documents,
                      path: getDeviceRelativePath(filename),
                    });
              } catch (error) {
                if (isMissingSavedMediaError(error)) {
                  throw new ServiceError(
                    "NOT_FOUND",
                    "This media file is not saved on this device.",
                  );
                }
                throw error;
              }
              return playbackSource(
                Capacitor.convertFileSrc(file.uri),
                filename,
              );
            }
            const file = await readDeviceFile(filename);
            if (!file) {
              throw new ServiceError(
                "NOT_FOUND",
                "This media file is not in the selected download folder. Use Download again to save it to your device.",
              );
            }
            const url = URL.createObjectURL(
              new Blob([file], { type: mediaMimeType(filename, file.type) }),
            );
            return playbackSource(url, filename, true);
          }

          const { ticket } = await request<{ ticket: string }>(
            "files/open-session",
            {
              method: "POST",
              body: JSON.stringify({ path: serverPath }),
              headers: { "Content-Type": "application/json" },
            },
          );
          return playbackSource(
            urlFor(`files/open/${encodeURIComponent(ticket)}`),
            filename,
          );
        } catch (error) {
          if (error instanceof ServiceError && error.code === "NOT_FOUND") {
            if (!serverPath) throw error;
            throw new ServiceError(
              "NOT_FOUND",
              "This media file is no longer available. Use Download again to save it to your device.",
            );
          }
          throw error;
        }
      },
      downloadFile: async (itemId, filename, serverPath) => {
        if (serverPath) {
          const jobId = itemId.startsWith("lib_") ? itemId.slice(4) : itemId;
          await saveCompletedFileToDevice(jobId, filename, serverPath);
          return;
        }
        if (typeof window === "undefined") {
          throw new ServiceError(
            "UNAVAILABLE",
            "Files can only be downloaded from a browser.",
          );
        }
        if (Capacitor.isNativePlatform()) {
          const isAndroid = Capacitor.getPlatform() === "android";
          const file = isAndroid
            ? await getDownloadUri({
                relativePath: getMediaDockRelativePath(filename)
                  .split("/")
                  .slice(1)
                  .join("/"),
              })
            : await Filesystem.getUri({
                directory: Directory.Documents,
                path: getDeviceRelativePath(filename),
              });
          clickDownloadLink(Capacitor.convertFileSrc(file.uri), filename);
          return;
        }
        const file = await readDeviceFile(filename);
        if (!file) {
          throw new ServiceError(
            "NOT_FOUND",
            "This media file is not in the selected download folder. Use Download again to save it to your device.",
          );
        }
        const downloadUrl = URL.createObjectURL(file);
        try {
          clickDownloadLink(downloadUrl, filename);
        } finally {
          window.setTimeout(() => URL.revokeObjectURL(downloadUrl), 1000);
        }
      },
      saveCompletedFile: async (jobId, filename, serverPath, destination) => {
        return saveCompletedFileToDevice(
          jobId,
          filename,
          serverPath,
          destination,
        );
      },
      removeFile: async (itemId, filename) => {
        await removeDeviceFile(itemId, filename);
      },
      copyPath: async (filename) => {
        try {
          await writeClipboardText(filename);
        } catch (error) {
          throw new ServiceError(
            "CLIPBOARD_UNAVAILABLE",
            error instanceof Error
              ? error.message
              : "Could not copy the file path.",
          );
        }
      },
      chooseFolder: async () => {
        return chooseDownloadDirectory();
      },
      getFolderName: async () => {
        return getDownloadDirectoryName();
      },
    },
    settings: createLocalSettingsService() as SettingsService,
  };
}
