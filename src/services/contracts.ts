import type {
  AppSettings,
  AudioExtractionFormat,
  DownloadEvent,
  DownloadJob,
  DownloadRequest,
  FormatOption,
  HistoryEntry,
  LibraryItem,
  LibraryQuery,
  MediaInfo,
  MediaPlaybackSource,
  OverviewStats,
  UrlValidation,
  VideoUploadSource,
} from "./types.ts";

/**
 * Service contracts. The UI only talks to these types, never to a concrete
 * implementation. To connect the real backend, write an implementation of each
 * contract (HTTP + WebSocket/SSE, or a desktop IPC bridge) and register it in
 * `src/services/index.ts`.
 */

export type Unsubscribe = () => void;

export type MediaService = {
  /** Quick client-side check before calling the analyzer. */
  validateUrl: (url: string) => UrlValidation;
  /** Suggested backend endpoint: POST /media/analyze { url } */
  analyze: (url: string) => Promise<MediaInfo>;
  /** Suggested backend endpoint: GET /media/:id/formats */
  getFormats: (mediaId: string) => Promise<FormatOption[]>;
  /** Resolves a short-lived, backend-streamed preview for analyzed media. */
  getPlaybackSource: (
    mediaId: string,
    kind: "audio" | "video",
  ) => Promise<MediaPlaybackSource>;
};

export type ClipboardService = {
  /** Reads raw clipboard text when the browser allows it. */
  readText: () => Promise<string>;
  /** Writes text using the browser clipboard when available. */
  writeText: (text: string) => Promise<void>;
  /** Returns a supported media URL if the clipboard contains one, or null. */
  readSupportedUrl: () => Promise<string | null>;
};

export type DownloadService = {
  /** Suggested backend endpoint: GET /downloads */
  list: () => Promise<DownloadJob[]>;
  /** Suggested backend endpoint: POST /downloads */
  start: (request: DownloadRequest) => Promise<DownloadJob>;
  /** Suggested backend endpoint: POST /downloads/:id/pause */
  pause: (jobId: string) => Promise<DownloadJob>;
  /** Suggested backend endpoint: POST /downloads/:id/resume */
  resume: (jobId: string) => Promise<DownloadJob>;
  /** Suggested backend endpoint: POST /downloads/:id/cancel */
  cancel: (jobId: string) => Promise<DownloadJob>;
  /** Suggested backend endpoint: POST /downloads/:id/retry */
  retry: (jobId: string) => Promise<DownloadJob>;
  /** Suggested backend endpoint: DELETE /downloads/:id */
  remove: (jobId: string) => Promise<void>;
  /** Suggested backend endpoint: GET /downloads/:id */
  getProgress: (jobId: string) => Promise<DownloadJob | null>;
  /** Real-time channel. Suggested transport: WebSocket /downloads/events */
  subscribe: (listener: (event: DownloadEvent) => void) => Unsubscribe;
  /** Applies the concurrency limit from settings. */
  setMaxConcurrent: (limit: number) => void;
};

export type VideoTranscodeService = {
  upload: (
    file: VideoUploadSource,
    targetHeight: 360 | 480 | 720 | 1080,
    onProgress: (progress: number) => void,
  ) => Promise<DownloadJob>;
};

export type VideoCompressionService = {
  upload: (
    file: VideoUploadSource,
    onProgress: (progress: number) => void,
  ) => Promise<DownloadJob>;
};

export type AudioExtractionService = {
  upload: (
    file: VideoUploadSource,
    outputFormat: AudioExtractionFormat,
    onProgress: (progress: number) => void,
  ) => Promise<DownloadJob>;
};

export type LibraryService = {
  /** Suggested backend endpoint: GET /library?kind=&search= */
  list: (query?: LibraryQuery) => Promise<LibraryItem[]>;
  /** Re-uploads a device-only video so the backend can generate thumbnails. */
  regenerateThumbnails: (itemId: string, filename: string) => Promise<void>;
  /** Uploads a library video and queues a bounded GIF conversion. */
  createGif: (
    item: Pick<LibraryItem, "id" | "filename">,
    startTimeSec: number,
    clipDurationSec: number,
    onProgress: (progress: number) => void,
  ) => Promise<DownloadJob>;
  /** Uploads a device video and queues a bounded GIF conversion. */
  createGifFromDevice: (
    item: { uri: string; filename: string; durationSec: number },
    startTimeSec: number,
    clipDurationSec: number,
    onProgress: (progress: number) => void,
  ) => Promise<DownloadJob>;
  /** Prepares an adaptive HLS stream from a backend or device library video. */
  prepareHls: (
    item: Pick<LibraryItem, "id" | "filename" | "filePath">,
    onProgress: (progress: number) => void,
  ) => Promise<DownloadJob>;
  /** Uploads a MediaStore video and queues HLS preparation for it. */
  prepareHlsFromDevice: (
    item: {
      id: string;
      uri: string;
      filename: string;
      title: string;
      creator: string;
      durationSec: number;
    },
    onProgress: (progress: number) => void,
  ) => Promise<DownloadJob>;
  /** Creates a private, short-lived playback source for a prepared HLS stream. */
  getHlsPlaybackSource: (itemId: string) => Promise<MediaPlaybackSource>;
  /** Removes the library entry and its managed file from disk. */
  remove: (itemId: string) => Promise<void>;
  /** Fires whenever the library changes (download finished, item removed). */
  subscribe: (listener: () => void) => Unsubscribe;
};

export type HistoryService = {
  /** Suggested backend endpoint: GET /history */
  list: () => Promise<HistoryEntry[]>;
  /** Persists a terminal download record on this device. */
  remember: (entry: HistoryEntry) => Promise<void>;
  /** Suggested backend endpoint: DELETE /history/:id */
  remove: (entryId: string) => Promise<void>;
  /** Suggested backend endpoint: DELETE /history */
  clear: () => Promise<void>;
  subscribe: (listener: () => void) => Unsubscribe;
};

export type StatsService = {
  /** Suggested backend endpoint: GET /stats/overview?days= */
  getOverview: (days: number) => Promise<OverviewStats>;
};

export type ConnectivityService = {
  checkBackend: () => Promise<boolean>;
};

/** Local filesystem bridge. A desktop shell (Tauri, Electron, native) implements this. */
export type FileSystemService = {
  openFile: (
    itemId: string,
    filename: string,
    serverPath?: string,
  ) => Promise<MediaPlaybackSource | null>;
  downloadFile: (
    itemId: string,
    filename: string,
    serverPath?: string,
  ) => Promise<void>;
  removeFile: (itemId: string, filename: string) => Promise<void>;
  copyPath: (filename: string) => Promise<void>;
  saveCompletedFile: (
    jobId: string,
    filename: string,
    serverPath: string,
    destination?: string,
  ) => Promise<string>;
  chooseFolder: () => Promise<string | null>;
  getFolderName: () => Promise<string | null>;
};

export type SettingsService = {
  get: () => Promise<AppSettings>;
  update: (next: AppSettings) => Promise<AppSettings>;
  reset: () => Promise<AppSettings>;
};

export type AppServices = {
  media: MediaService;
  clipboard: ClipboardService;
  downloads: DownloadService;
  videoTranscodes: VideoTranscodeService;
  videoCompressions: VideoCompressionService;
  audioExtractions: AudioExtractionService;
  library: LibraryService;
  history: HistoryService;
  stats: StatsService;
  connectivity: ConnectivityService;
  fileSystem: FileSystemService;
  settings: SettingsService;
};
