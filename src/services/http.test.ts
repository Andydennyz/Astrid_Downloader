import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Capacitor } from "@capacitor/core";

const {
  getSupabaseSession,
  getGuestToken,
  getDownloadDirectoryName,
  getMediaDockRelativeDirectory,
  getMediaDockRelativePath,
  readDeviceFile,
  writeDeviceFile,
  downloadFile,
  uploadFile,
  makeDirectory,
  getUri,
  downloadToDownloads,
  getDownloadUri,
  addListener,
} = vi.hoisted(() => ({
  getSupabaseSession: vi.fn(),
  getGuestToken: vi.fn(),
  getDownloadDirectoryName: vi.fn(),
  getMediaDockRelativeDirectory: vi.fn(),
  getMediaDockRelativePath: vi.fn(),
  readDeviceFile: vi.fn(),
  writeDeviceFile: vi.fn(),
  downloadFile: vi.fn(),
  uploadFile: vi.fn(),
  makeDirectory: vi.fn(),
  getUri: vi.fn(),
  downloadToDownloads: vi.fn(),
  getDownloadUri: vi.fn(),
  addListener: vi.fn(),
}));

vi.mock("../lib/supabase.ts", () => ({ getSupabaseSession }));
vi.mock("../lib/guest.ts", () => ({ getGuestToken }));
vi.mock("@capacitor/file-transfer", () => ({
  FileTransfer: { addListener, downloadFile, uploadFile },
}));
vi.mock("@capacitor/filesystem", () => ({
  Directory: { Documents: "DOCUMENTS" },
  Filesystem: {
    mkdir: makeDirectory,
    getUri,
  },
}));
vi.mock("./native-storage.ts", () => ({ downloadToDownloads, getDownloadUri }));
vi.mock("./device-storage.ts", () => ({
  BROWSER_DOWNLOADS_MODE: "browser-downloads",
  NATIVE_DOCUMENTS_MODE: "native-documents",
  chooseDownloadDirectory: vi.fn(),
  getDeviceRelativePath: vi.fn(),
  getMediaDockRelativeDirectory,
  getMediaDockRelativePath,
  getDownloadDirectoryName,
  readDeviceFile,
  removeDeviceFile: vi.fn(),
  writeDeviceFile,
}));

import { createHttpServices } from "./http.ts";
import {
  BROWSER_DOWNLOADS_MODE,
  NATIVE_DOCUMENTS_MODE,
} from "./device-storage.ts";
import { HISTORY_STORAGE_KEY } from "./history-storage.ts";

describe("HTTP service authentication", () => {
  beforeEach(async () => {
    vi.stubEnv("VITE_API_BASE_URL", "");
    vi.stubEnv("VITE_BACKEND_URL", "");
    window.localStorage.removeItem(HISTORY_STORAGE_KEY);
    vi.stubEnv("DEV", false);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(new Response(null, { status: 200 })),
    );
    await createHttpServices().connectivity.checkBackend();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.stubEnv("VITE_API_BASE_URL", "");
    vi.stubEnv("VITE_BACKEND_URL", "");
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    vi.resetAllMocks();
  });

  it.each([
    ["https://www.facebook.com/watch/?v=123", "facebook"],
    ["https://www.instagram.com/reel/abc123/", "instagram"],
    ["https://pin.it/abc123", "pinterest"],
  ] as const)("recognizes %s as a supported platform", (url, platform) => {
    expect(createHttpServices().media.validateUrl(url)).toEqual({
      valid: true,
      platform,
    });
  });

  it("uses a guest token when there is no signed-in session", async () => {
    getSupabaseSession.mockResolvedValue(null);
    getGuestToken.mockReturnValue("guest-token");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "media-1",
          sourceUrl: "https://example.com/media",
          platform: "other",
          title: "Test media",
          creator: "Test creator",
          durationSec: 30,
          thumbnailUrl: "",
          uploadedAt: "2026-01-01T00:00:00Z",
          formats: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await createHttpServices().media.analyze("https://example.com/media");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/media/analyze",
      expect.objectContaining({
        headers: expect.objectContaining({ "X-Guest-Token": "guest-token" }),
      }),
    );
  });

  it("uploads a video with guest auth and reports upload progress", async () => {
    getSupabaseSession.mockResolvedValue(null);
    getGuestToken.mockReturnValue("guest-token");
    const responsePayload = {
      id: "job-transcode",
      request: {
        sourceUrl: "",
        title: "Test video",
        creator: "Uploaded video",
        thumbnailUrl: "",
        durationSec: 0,
        destination: ".",
        filename: "Test video",
        selection: {
          mode: "video",
          videoQuality: "720p",
          audioFormat: "best",
          container: "mp4",
          operation: "video-transcode",
          targetHeight: 720,
          inputExtension: "mp4",
        },
      },
      kind: "video",
      extension: "mp4",
      qualityLabel: "720p",
      status: "queued",
      progress: 0,
      downloadedBytes: 0,
      totalBytes: null,
      speedBps: null,
      etaSec: null,
      createdAt: "2026-01-01T00:00:00Z",
    };
    class MockXhr extends EventTarget {
      static latest: MockXhr | undefined;

      upload = new EventTarget();
      status = 200;
      statusText = "";
      responseText = JSON.stringify(responsePayload);
      headers: Record<string, string> = {};
      body: XMLHttpRequestBodyInit | null = null;

      constructor() {
        super();
        MockXhr.latest = this;
      }

      open = vi.fn();

      setRequestHeader(name: string, value: string) {
        this.headers[name] = value;
      }

      send(body: XMLHttpRequestBodyInit | null) {
        this.body = body;
        this.upload.dispatchEvent(
          new ProgressEvent("progress", {
            lengthComputable: true,
            loaded: 4,
            total: 4,
          }),
        );
        this.dispatchEvent(new Event("load"));
      }
    }
    vi.stubGlobal("XMLHttpRequest", MockXhr);
    const file = new File(["video"], "Test clip.mp4", { type: "video/mp4" });
    const onProgress = vi.fn();
    const services = createHttpServices();

    const source = {
      kind: "file" as const,
      file,
      filename: file.name,
      sizeBytes: file.size,
    };
    const job = await services.videoTranscodes.upload(source, 720, onProgress);
    const xhrInstance = MockXhr.latest;
    if (!xhrInstance)
      throw new Error("The video upload did not create an XHR.");

    expect(job.id).toBe("job-transcode");
    expect(xhrInstance.headers).toMatchObject({
      "Content-Type": "application/octet-stream",
      "X-MediaDock-Target-Height": "720",
      "X-MediaDock-Filename": "Test%20clip.mp4",
      "X-Guest-Token": "guest-token",
    });

    expect(xhrInstance.body).toBe(file);
    expect(onProgress).toHaveBeenCalledWith(1);

    await services.videoCompressions.upload(source, onProgress);
    const compressionXhr = MockXhr.latest;
    if (!compressionXhr)
      throw new Error("The video compression upload did not create an XHR.");
    expect(compressionXhr.open).toHaveBeenCalledWith(
      "POST",
      "/api/v1/compressions",
    );
    expect(compressionXhr.headers).toMatchObject({
      "X-MediaDock-Filename": "Test%20clip.mp4",
      "X-Guest-Token": "guest-token",
    });
    expect(compressionXhr.body).toBe(file);

    await services.audioExtractions.upload(source, "ogg", onProgress);
    const audioXhr = MockXhr.latest;
    if (!audioXhr)
      throw new Error("The audio extraction upload did not create an XHR.");
    expect(audioXhr.open).toHaveBeenCalledWith(
      "POST",
      "/api/v1/audio-extractions",
    );
    expect(audioXhr.headers).toMatchObject({
      "X-MediaDock-Audio-Format": "ogg",
      "X-MediaDock-Filename": "Test%20clip.mp4",
      "X-Guest-Token": "guest-token",
    });
    expect(audioXhr.body).toBe(file);
  });

  it("uploads a device URI as multipart without loading the video into JavaScript", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    getSupabaseSession.mockResolvedValue(null);
    getGuestToken.mockReturnValue("guest-token");
    addListener.mockResolvedValue({ remove: vi.fn() });
    uploadFile.mockResolvedValue({
      responseCode: 200,
      response: JSON.stringify({
        id: "job-native",
        request: { selection: { operation: "video-transcode" } },
      }),
    });

    const services = createHttpServices();
    const job = await services.videoTranscodes.upload(
      {
        kind: "device",
        uri: "content://media/external/video/42",
        filename: "Phone clip.mp4",
        sizeBytes: 1234,
      },
      480,
      vi.fn(),
    );

    expect(job.id).toBe("job-native");
    expect(uploadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/api/v1/transcodes",
        path: "content://media/external/video/42",
        fileKey: "file",
        progress: true,
        headers: expect.objectContaining({
          "X-MediaDock-Target-Height": "480",
          "X-MediaDock-Filename": "Phone%20clip.mp4",
          "X-Guest-Token": "guest-token",
        }),
      }),
    );
  });

  it("re-uploads a device-only video with guest auth for thumbnail generation", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("web");
    getSupabaseSession.mockResolvedValue(null);
    getGuestToken.mockReturnValue("guest-token");
    const file = new File(["video-data"], "clip.mp4", { type: "video/mp4" });
    readDeviceFile.mockResolvedValue(file);
    uploadFile.mockResolvedValue({ responseCode: "200" });

    await createHttpServices().library.regenerateThumbnails(
      "lib_video-1",
      "MediaDock/videos/clip.mp4",
    );

    expect(uploadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/api/v1/library/lib_video-1/thumbnails",
        path: "MediaDock/videos/clip.mp4",
        blob: file,
        fileKey: "file",
        headers: { "X-Guest-Token": "guest-token" },
      }),
    );
  });

  it("uses the native Android media URI for thumbnail re-uploads", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    getGuestToken.mockReturnValue("guest-token");
    getMediaDockRelativePath.mockReturnValue("MediaDock/videos/clip.mp4");
    getDownloadUri.mockResolvedValue({
      uri: "content://media/external/video/media/7",
    });
    uploadFile.mockResolvedValue({ responseCode: "200" });

    await createHttpServices().library.regenerateThumbnails(
      "lib_video-1",
      "MediaDock/videos/clip.mp4",
    );

    expect(getDownloadUri).toHaveBeenCalledWith({
      relativePath: "videos/clip.mp4",
    });
    expect(uploadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/api/v1/library/lib_video-1/thumbnails",
        path: "content://media/external/video/media/7",
        headers: { "X-Guest-Token": "guest-token" },
      }),
    );
  });

  it("uploads a library video from Android storage to create a GIF", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    getGuestToken.mockReturnValue("guest-token");
    getMediaDockRelativePath.mockReturnValue("MediaDock/videos/clip.mp4");
    getDownloadUri.mockResolvedValue({
      uri: "content://media/external/video/media/7",
    });
    addListener.mockResolvedValue({ remove: vi.fn() });
    uploadFile.mockResolvedValue({
      responseCode: "200",
      response: JSON.stringify({
        id: "job-gif",
        extension: "gif",
        kind: "video",
        qualityLabel: "GIF · 12 fps · 480 px",
        status: "queued",
        request: {
          selection: { operation: "gif-conversion" },
        },
      }),
    });

    const job = await createHttpServices().library.createGif(
      { id: "lib-video-1", filename: "MediaDock/videos/clip.mp4" },
      2.5,
      4,
      vi.fn(),
    );

    expect(job).toMatchObject({ id: "job-gif", extension: "gif" });
    expect(getDownloadUri).toHaveBeenCalledWith({
      relativePath: "videos/clip.mp4",
    });
    expect(uploadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/api/v1/library/lib-video-1/gifs?startTimeSec=2.5&clipDurationSec=4",
        params: {},
        path: "content://media/external/video/media/7",
        fileKey: "file",
        headers: { "X-Guest-Token": "guest-token" },
      }),
    );
    expect(addListener).toHaveBeenCalledWith("progress", expect.any(Function));
  });

  it("uploads an Android device video for GIF conversion without a library item", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    getGuestToken.mockReturnValue("guest-token");
    addListener.mockResolvedValue({ remove: vi.fn() });
    uploadFile.mockResolvedValue({
      responseCode: "200",
      response: JSON.stringify({
        id: "job-device-gif",
        extension: "gif",
        kind: "video",
        qualityLabel: "GIF · 12 fps · 480 px",
        status: "queued",
        request: {
          selection: { operation: "gif-conversion" },
        },
      }),
    });

    const job = await createHttpServices().library.createGifFromDevice(
      {
        uri: "content://media/external/video/media/9",
        filename: "Phone clip.mp4",
        durationSec: 32,
      },
      4,
      2.5,
      vi.fn(),
    );

    expect(job).toMatchObject({ id: "job-device-gif", extension: "gif" });
    expect(uploadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/api/v1/gifs?startTimeSec=4&clipDurationSec=2.5&sourceDurationSec=32",
        params: {},
        path: "content://media/external/video/media/9",
        fileKey: "file",
        headers: {
          "X-Guest-Token": "guest-token",
          "X-MediaDock-Filename": "Phone%20clip.mp4",
        },
      }),
    );
  });

  it("formats structured GIF upload validation errors", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    getGuestToken.mockReturnValue("guest-token");
    addListener.mockResolvedValue({ remove: vi.fn() });
    uploadFile.mockRejectedValue({
      data: {
        httpStatus: 422,
        body: JSON.stringify({
          detail: [
            {
              loc: ["query", "startTimeSec"],
              msg: "Field required",
            },
            {
              loc: ["query", "clipDurationSec"],
              msg: "Field required",
            },
          ],
        }),
      },
    });

    await expect(
      createHttpServices().library.createGifFromDevice(
        {
          uri: "content://media/external/video/media/9",
          filename: "Phone clip.mp4",
          durationSec: 32,
        },
        4,
        2.5,
        vi.fn(),
      ),
    ).rejects.toThrow(
      "query.startTimeSec: Field required; query.clipDurationSec: Field required",
    );
  });

  it("uploads a device-only library video to prepare an HLS stream", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    getGuestToken.mockReturnValue("guest-token");
    getMediaDockRelativePath.mockReturnValue("MediaDock/videos/clip.mp4");
    getDownloadUri.mockResolvedValue({
      uri: "content://media/external/video/media/7",
    });
    addListener.mockResolvedValue({ remove: vi.fn() });
    uploadFile.mockResolvedValue({
      responseCode: "200",
      response: JSON.stringify({
        id: "job-hls",
        extension: "m3u8",
        kind: "video",
        qualityLabel: "Adaptive HLS",
        status: "queued",
        request: {
          selection: {
            operation: "hls-streaming",
            sourceLibraryId: "lib-video-1",
          },
        },
      }),
    });

    const job = await createHttpServices().library.prepareHls(
      {
        id: "lib-video-1",
        filename: "MediaDock/videos/clip.mp4",
        filePath: "",
      },
      vi.fn(),
    );

    expect(job).toMatchObject({ id: "job-hls", extension: "m3u8" });
    expect(uploadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/api/v1/library/lib-video-1/hls-upload",
        path: "content://media/external/video/media/7",
        fileKey: "file",
        progress: true,
        headers: { "X-Guest-Token": "guest-token" },
      }),
    );
  });

  it("uploads a MediaStore video to create a device HLS stream", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    getGuestToken.mockReturnValue("guest-token");
    addListener.mockResolvedValue({ remove: vi.fn() });
    uploadFile.mockResolvedValue({
      responseCode: "200",
      response: JSON.stringify({
        id: "job-device-hls",
        extension: "m3u8",
        kind: "video",
        qualityLabel: "Adaptive HLS",
        status: "queued",
        request: {
          selection: {
            operation: "hls-streaming",
            sourceLibraryId: "lib-device-42",
          },
        },
      }),
    });

    const job = await createHttpServices().library.prepareHlsFromDevice(
      {
        id: "video:42",
        uri: "content://media/external/video/42",
        filename: "Family trip.mp4",
        title: "Family trip",
        creator: "On this device",
        durationSec: 90,
      },
      vi.fn(),
    );

    expect(job.request.selection.sourceLibraryId).toBe("lib-device-42");
    expect(uploadFile).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/api/v1/device-media/hls",
        path: "content://media/external/video/42",
        fileKey: "file",
        progress: true,
        params: {
          filename: "Family trip.mp4",
          title: "Family trip",
          creator: "On this device",
          durationSec: "90",
        },
        headers: { "X-Guest-Token": "guest-token" },
      }),
    );
  });

  it("explains when the backend does not provide device-storage HLS uploads", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    getGuestToken.mockReturnValue("guest-token");
    addListener.mockResolvedValue({ remove: vi.fn() });
    uploadFile.mockRejectedValue({
      data: {
        httpStatus: 404,
        body: JSON.stringify({ detail: "Not Found" }),
      },
    });

    await expect(
      createHttpServices().library.prepareHlsFromDevice(
        {
          id: "video:42",
          uri: "content://media/external/video/42",
          filename: "Family trip.mp4",
          title: "Family trip",
          creator: "On this device",
          durationSec: 90,
        },
        vi.fn(),
      ),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: expect.stringContaining(
        "Deploy the backend version with POST /api/v1/device-media/hls",
      ),
    });
  });

  it("prepares backend-stored HLS directly and opens a private playback URL", async () => {
    getGuestToken.mockReturnValue("guest-token");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "job-hls",
            extension: "m3u8",
            kind: "video",
            qualityLabel: "Adaptive HLS",
            status: "queued",
            request: { selection: { operation: "hls-streaming" } },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ ticket: "private-ticket", title: "Test video" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
    vi.stubGlobal("fetch", fetchMock);
    const library = createHttpServices().library;

    await library.prepareHls(
      {
        id: "lib-video-1",
        filename: "video.mp4",
        filePath: "/managed/video.mp4",
      },
      vi.fn(),
    );
    const source = await library.getHlsPlaybackSource("lib-video-1");

    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "/api/v1/library/lib-video-1/hls",
      expect.objectContaining({ method: "POST" }),
    );
    expect(source).toEqual({
      url: "/api/v1/hls/private-ticket/master.m3u8",
      title: "Test video",
      element: "video",
      isHls: true,
    });
  });

  it("offers sign-in when a guest link is not supported", async () => {
    getSupabaseSession.mockResolvedValue(null);
    getGuestToken.mockReturnValue("guest-token");
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(
            JSON.stringify({ detail: "Sign in to use other supported sites." }),
            { status: 403, headers: { "Content-Type": "application/json" } },
          ),
        ),
    );

    await expect(
      createHttpServices().media.analyze("https://example.com/media"),
    ).rejects.toMatchObject({
      code: "INVALID_STATE",
      message: "Sign in to use other supported sites.",
    });
  });

  it("merges locally saved metadata with database history for signed-in users", async () => {
    getSupabaseSession.mockResolvedValue({ access_token: "signed-token" });
    const localEntry = {
      id: "hist_local",
      title: "Offline metadata",
      creator: "Creator",
      thumbnailUrl: "",
      sourceUrl: "https://example.com/local",
      platform: "other",
      kind: "video",
      status: "completed",
      durationSec: 30,
      extension: "mp4",
      qualityLabel: "720p",
      timestamp: "2026-11-25T10:00:00.000Z",
    };
    window.localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify([localEntry]),
    );
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            ...localEntry,
            id: "hist_remote",
            title: "Database metadata",
            sourceUrl: "https://example.com/remote",
            timestamp: "2026-11-25T10:01:00.000Z",
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const history = await createHttpServices().history.list();

    expect(history.map((entry) => entry.title)).toEqual([
      "Database metadata",
      "Offline metadata",
    ]);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/history",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer signed-token",
        }),
      }),
    );
    expect(
      JSON.parse(window.localStorage.getItem(HISTORY_STORAGE_KEY) ?? "[]"),
    ).toHaveLength(2);
  });

  it("uses saved history when the backend cannot be reached", async () => {
    const localEntry = {
      id: "hist_offline",
      title: "Saved offline",
      creator: "Creator",
      thumbnailUrl: "",
      sourceUrl: "https://example.com/video",
      platform: "other",
      kind: "video",
      status: "completed",
      durationSec: 30,
      extension: "mp4",
      qualityLabel: "720p",
      sizeBytes: 1200,
      filename: "video.mp4",
      timestamp: "2026-11-25T10:00:00.000Z",
    };
    window.localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify([localEntry]),
    );
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));

    await expect(createHttpServices().history.list()).resolves.toMatchObject([
      { id: "hist_offline", title: "Saved offline" },
    ]);
  });

  it("shows locally completed media when the backend cannot be reached", async () => {
    const localEntry = {
      id: "hist_offline",
      title: "Saved offline",
      creator: "Creator",
      thumbnailUrl: "",
      sourceUrl: "https://example.com/video",
      platform: "other",
      kind: "video",
      status: "completed",
      durationSec: 30,
      extension: "mp4",
      qualityLabel: "720p",
      sizeBytes: 1200,
      filename: "video.mp4",
      timestamp: "2026-11-25T10:00:00.000Z",
    };
    window.localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify([localEntry]),
    );
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));

    await expect(
      createHttpServices().library.list({ kind: "video" }),
    ).resolves.toMatchObject([
      { title: "Saved offline", filename: "video.mp4" },
    ]);
  });

  it("builds overview counts and storage totals from local history offline", async () => {
    const timestamp = new Date().toISOString();
    window.localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify([
        {
          id: "hist_offline",
          title: "Saved offline",
          creator: "Creator",
          thumbnailUrl: "",
          sourceUrl: "https://example.com/video",
          platform: "other",
          kind: "video",
          status: "completed",
          durationSec: 30,
          extension: "mp4",
          qualityLabel: "720p",
          sizeBytes: 1200,
          filename: "video.mp4",
          timestamp,
        },
      ]),
    );
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("offline")));

    const stats = await createHttpServices().stats.getOverview(14);

    expect(stats).toMatchObject({
      totalDownloads: 1,
      completed: 1,
      failed: 0,
      storageBytes: 1200,
    });
    expect(
      stats.activity.find((point) => point.date === timestamp.slice(0, 10)),
    ).toMatchObject({ video: 1, audio: 0 });
  });

  it("uses local metadata for signed-out users across history, library, and overview", async () => {
    const timestamp = new Date().toISOString();
    window.localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify([
        {
          id: "hist_guest",
          title: "Guest download",
          creator: "Creator",
          thumbnailUrl: "",
          sourceUrl: "https://example.com/video",
          platform: "other",
          kind: "video",
          status: "completed",
          durationSec: 30,
          extension: "mp4",
          qualityLabel: "720p",
          sizeBytes: 2400,
          filename: "guest-video.mp4",
          timestamp,
        },
      ]),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: "Not authenticated." }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );
    const services = createHttpServices();

    await expect(services.history.list()).resolves.toMatchObject([
      { title: "Guest download" },
    ]);
    await expect(
      services.library.list({ kind: "video" }),
    ).resolves.toMatchObject([
      { title: "Guest download", filename: "guest-video.mp4" },
    ]);
    await expect(services.stats.getOverview(14)).resolves.toMatchObject({
      totalDownloads: 1,
      completed: 1,
      storageBytes: 2400,
    });
  });

  it("includes completed device history in Android library pages", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    getSupabaseSession.mockResolvedValue(null);
    getGuestToken.mockReturnValue("guest-token");
    window.localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify([
        {
          id: "hist_job-1",
          title: "Phone video",
          creator: "Creator",
          thumbnailUrl: "https://example.com/thumb.jpg",
          sourceUrl: "https://www.youtube.com/watch?v=clip",
          platform: "youtube",
          kind: "video",
          status: "completed",
          durationSec: 60,
          extension: "mp4",
          qualityLabel: "720p",
          sizeBytes: 1200,
          filename: "MediaDock/videos/clip.mp4",
          timestamp: new Date().toISOString(),
        },
      ]),
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(
        () =>
          new Response(JSON.stringify([]), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
      ),
    );

    const items = await createHttpServices().library.list({ kind: "video" });

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: "lib_job-1",
      title: "Phone video",
      filename: "MediaDock/videos/clip.mp4",
      platform: "youtube",
      height: 720,
      sizeBytes: 1200,
    });
  });

  it("includes local Android history in overview counts and storage totals", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    getSupabaseSession.mockResolvedValue(null);
    getGuestToken.mockReturnValue("guest-token");
    const timestamp = new Date().toISOString();
    window.localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify([
        {
          id: "hist-complete",
          title: "Completed video",
          creator: "Creator",
          thumbnailUrl: "",
          sourceUrl: "https://example.com/video",
          platform: "other",
          kind: "video",
          status: "completed",
          durationSec: 60,
          extension: "mp4",
          qualityLabel: "720p",
          sizeBytes: 2048,
          filename: "video.mp4",
          timestamp,
        },
        {
          id: "hist-failed",
          title: "Failed audio",
          creator: "Creator",
          thumbnailUrl: "",
          sourceUrl: "https://example.com/audio",
          platform: "other",
          kind: "audio",
          status: "failed",
          durationSec: 30,
          extension: "mp3",
          qualityLabel: "320 kbps",
          timestamp,
        },
      ]),
    );
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      const body = url.includes("stats/overview")
        ? {
            totalDownloads: 0,
            completed: 0,
            failed: 0,
            storageBytes: 0,
            activity: [],
          }
        : [];
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    });
    vi.stubGlobal("fetch", fetchMock);

    const stats = await createHttpServices().stats.getOverview(14);

    expect(stats).toMatchObject({
      totalDownloads: 2,
      completed: 1,
      failed: 1,
      storageBytes: 2048,
    });
    expect(
      stats.activity.find((point) => point.date === timestamp.slice(0, 10)),
    ).toMatchObject({ video: 1, audio: 1 });
  });

  it("clears local and database history together", async () => {
    getSupabaseSession.mockResolvedValue({ access_token: "signed-token" });
    window.localStorage.setItem(
      HISTORY_STORAGE_KEY,
      JSON.stringify([
        {
          id: "hist_local",
          title: "Video",
          creator: "Creator",
          thumbnailUrl: "",
          sourceUrl: "https://example.com/video",
          platform: "other",
          kind: "video",
          status: "completed",
          durationSec: 30,
          extension: "mp4",
          qualityLabel: "720p",
          timestamp: "2026-11-25T10:00:00.000Z",
        },
      ]),
    );
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await createHttpServices().history.clear();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/history",
      expect.objectContaining({ method: "DELETE" }),
    );
    expect(window.localStorage.getItem(HISTORY_STORAGE_KEY)).toBe("[]");
  });

  it("uses the same-origin proxy for the local backend during development", async () => {
    vi.stubEnv("DEV", true);
    vi.stubEnv("VITE_API_BASE_URL", "http://127.0.0.1:8000/api/v1");
    getSupabaseSession.mockResolvedValue(null);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "media-1",
          sourceUrl: "https://example.com/media",
          platform: "other",
          title: "Test media",
          creator: "Test creator",
          durationSec: 30,
          thumbnailUrl: "",
          uploadedAt: "2026-01-01T00:00:00Z",
          formats: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await createHttpServices().media.analyze("https://example.com/media");

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/media/analyze",
      expect.any(Object),
    );
  });

  it("uses the deployed API by default in production builds", async () => {
    vi.stubEnv("DEV", false);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createHttpServices().connectivity.checkBackend(),
    ).resolves.toBe(true);

    expect(fetchMock).toHaveBeenCalledWith(
      "https://astrid-downloader.ethiodeploy.xyz/api/v1/health",
      expect.objectContaining({ cache: "no-store" }),
    );
  });

  it("uses the same-origin API path first and falls back to the running production API", async () => {
    vi.stubEnv("DEV", false);
    vi.stubEnv("VITE_API_BASE_URL", "/api/v1");
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Network unavailable"))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const services = createHttpServices();

    await expect(services.connectivity.checkBackend()).resolves.toBe(true);
    await expect(services.media.getFormats("media-1")).resolves.toEqual([]);

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/api/v1/health",
      "https://astrid-downloader.ethiodeploy.xyz/api/v1/health",
      "https://astrid-downloader.ethiodeploy.xyz/api/v1/media/media-1/formats",
    ]);
  });

  it("keeps the previous production API as a fallback when the active API is down", async () => {
    vi.stubEnv("DEV", false);
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Network unavailable"))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const services = createHttpServices();

    await expect(services.connectivity.checkBackend()).resolves.toBe(true);
    await expect(services.media.getFormats("media-1")).resolves.toEqual([]);

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://astrid-downloader.ethiodeploy.xyz/api/v1/health",
      "https://astrid-downloader.ethiodeploy.app/api/v1/health",
      "https://astrid-downloader.ethiodeploy.app/api/v1/media/media-1/formats",
    ]);
  });

  it("retries a read-only request after a gateway failure", async () => {
    vi.stubEnv("DEV", false);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createHttpServices().media.getFormats("media-1"),
    ).resolves.toEqual([]);

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://astrid-downloader.ethiodeploy.xyz/api/v1/media/media-1/formats",
      "https://astrid-downloader.ethiodeploy.app/api/v1/health",
      "https://astrid-downloader.ethiodeploy.app/api/v1/media/media-1/formats",
    ]);
  });

  it("does not replay a failed request that could create a duplicate job", async () => {
    vi.stubEnv("DEV", false);
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("Network unavailable"))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify([]), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const services = createHttpServices();

    await expect(
      services.media.analyze("https://example.com/media"),
    ).rejects.toMatchObject({ code: "NETWORK" });
    await expect(services.media.getFormats("media-1")).resolves.toEqual([]);

    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "https://astrid-downloader.ethiodeploy.xyz/api/v1/media/analyze",
      "https://astrid-downloader.ethiodeploy.app/api/v1/health",
      "https://astrid-downloader.ethiodeploy.app/api/v1/media/media-1/formats",
    ]);
  });

  it("treats a rate-limited health check as a reachable backend", async () => {
    vi.stubEnv("DEV", false);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(null, { status: 429 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createHttpServices().connectivity.checkBackend(),
    ).resolves.toBe(true);
  });

  it("sends the current Supabase access token with media analysis", async () => {
    getSupabaseSession.mockResolvedValue({ access_token: "test-access-token" });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: "media-1",
          sourceUrl: "https://example.com/media",
          platform: "other",
          title: "Test media",
          creator: "Test creator",
          durationSec: 30,
          thumbnailUrl: "",
          uploadedAt: "2026-01-01T00:00:00Z",
          formats: [],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await createHttpServices().media.analyze("https://example.com/media");

    expect(getSupabaseSession).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/media/analyze",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer test-access-token",
        }),
      }),
    );
  });

  it("explains how to recover when the API rejects a missing session", async () => {
    getSupabaseSession.mockResolvedValue(null);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: "Missing bearer token." }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    await expect(
      createHttpServices().media.analyze("https://example.com/media"),
    ).rejects.toThrow(
      "Your session is missing or expired. Refresh the page or sign in again.",
    );
  });

  it("explains how to recover when the backend cannot be reached", async () => {
    getSupabaseSession.mockResolvedValue(null);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
    );

    await expect(
      createHttpServices().media.analyze("https://example.com/media"),
    ).rejects.toThrow(
      "The online service is unavailable. Your saved media and history remain available.",
    );
  });

  it("returns null for a download that no longer exists", async () => {
    getSupabaseSession.mockResolvedValue(null);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ detail: "Download job not found." }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        }),
      ),
    );

    await expect(
      createHttpServices().downloads.getProgress("deleted-job"),
    ).resolves.toBeNull();
  });

  it("preserves validation errors as invalid-URL service errors", async () => {
    getSupabaseSession.mockResolvedValue(null);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            detail: "A valid absolute HTTP or HTTPS media URL is required.",
          }),
          {
            status: 422,
            headers: { "Content-Type": "application/json" },
          },
        ),
      ),
    );

    await expect(
      createHttpServices().media.analyze("ftp://example.com/media"),
    ).rejects.toMatchObject({
      code: "INVALID_URL",
    });
  });

  it("returns an in-app player source for a server media file without opening a popup", async () => {
    getSupabaseSession.mockResolvedValue({ access_token: "test-access-token" });
    const open = vi.spyOn(window, "open");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ticket: "signed-ticket" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const path = "C:\\storage\\video.mp4";

    const source = await createHttpServices().fileSystem.openFile(
      "library-1",
      "video.mp4",
      path,
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/files/open-session",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ path }),
        headers: expect.objectContaining({
          Authorization: "Bearer test-access-token",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
    expect(source).toEqual({
      url: "/api/v1/files/open/signed-ticket",
      title: "video.mp4",
      element: "video",
      isHls: false,
      isObjectUrl: false,
    });
  });

  it("returns a revocable in-app source for a device video", async () => {
    readDeviceFile.mockResolvedValue(new File(["video"], "video.mp4"));
    const createObjectURL = vi.fn().mockReturnValue("blob:device-video");
    const open = vi.spyOn(window, "open");
    vi.stubGlobal("URL", { createObjectURL });

    const source = await createHttpServices().fileSystem.openFile(
      "library-1",
      "video.mp4",
    );

    expect(createObjectURL).toHaveBeenCalledWith(
      expect.objectContaining({ type: "video/mp4" }),
    );
    expect(open).not.toHaveBeenCalled();
    expect(source).toMatchObject({
      url: "blob:device-video",
      title: "video.mp4",
      element: "video",
      isObjectUrl: true,
    });
  });

  it("returns a player source for a shared Android download URI", async () => {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    const open = vi.spyOn(window, "open");
    vi.spyOn(Capacitor, "convertFileSrc").mockReturnValue(
      "http://localhost/_capacitor_file_/MediaDock/videos/clip.mp4",
    );
    getMediaDockRelativePath.mockReturnValue("MediaDock/videos/clip.mp4");
    getDownloadUri.mockResolvedValue({
      uri: "content://media/external/downloads/42",
    });

    const source = await createHttpServices().fileSystem.openFile(
      "library-1",
      "MediaDock/videos/clip.mp4",
    );

    expect(getDownloadUri).toHaveBeenCalledWith({
      relativePath: "videos/clip.mp4",
    });
    expect(open).not.toHaveBeenCalled();
    expect(source).toMatchObject({
      url: "http://localhost/_capacitor_file_/MediaDock/videos/clip.mp4",
      element: "video",
      isObjectUrl: false,
    });
  });

  it("reports a missing Android download as a missing local media file", async () => {
    vi.spyOn(Capacitor, "isNativePlatform").mockReturnValue(true);
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    getMediaDockRelativePath.mockReturnValue("MediaDock/audio/missing.mp3");
    getDownloadUri.mockRejectedValue(
      new Error("The saved MediaDock file was not found."),
    );

    await expect(
      createHttpServices().fileSystem.openFile("library-1", "missing.mp3"),
    ).rejects.toMatchObject({
      code: "NOT_FOUND",
      message: "This media file is not saved on this device.",
    });
  });

  it("explains how to restore a missing device media file", async () => {
    readDeviceFile.mockResolvedValue(null);
    const open = vi.spyOn(window, "open");

    await expect(
      createHttpServices().fileSystem.openFile("library-1", "video.mp4"),
    ).rejects.toThrow(
      "This media file is not in the selected download folder. Use Download again to save it to your device.",
    );
    expect(open).not.toHaveBeenCalled();
  });

  it("requests a short-lived backend preview stream for analyzed media", async () => {
    getSupabaseSession.mockResolvedValue({ access_token: "test-access-token" });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          ticket: "encrypted-preview-ticket",
          title: "Preview title",
          element: "video",
          isHls: false,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const source = await createHttpServices().media.getPlaybackSource(
      "media-1",
      "video",
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/media/media-1/preview",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ kind: "video" }),
        headers: expect.objectContaining({
          Authorization: "Bearer test-access-token",
        }),
      }),
    );
    expect(source).toEqual({
      url: "/api/v1/media/preview-stream/encrypted-preview-ticket",
      title: "Preview title",
      element: "video",
      isHls: false,
    });
  });

  it("streams a completed backend download to the device and releases the server copy", async () => {
    getSupabaseSession.mockResolvedValue({ access_token: "test-access-token" });
    writeDeviceFile.mockResolvedValue("video.mp4");
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ticket: "download-ticket" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ticket: "download-ticket" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(new Response("video bytes", { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "saved" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await createHttpServices().fileSystem.saveCompletedFile(
      "job-1",
      "video.mp4",
      "C:\\storage\\video.mp4",
      "./Video",
    );

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/files/download-session",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ path: "C:\\storage\\video.mp4" }),
        headers: expect.objectContaining({
          Authorization: "Bearer test-access-token",
        }),
      }),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/files/open/download-ticket",
    );
    expect(writeDeviceFile).toHaveBeenCalledWith(
      "job-1",
      "video.mp4",
      expect.any(ReadableStream),
      "./Video",
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      3,
      "/api/v1/downloads/job-1/device-saved",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ filename: "video.mp4" }),
      }),
    );
  });

  it("uses the browser download flow when folder selection is unavailable", async () => {
    getSupabaseSession.mockResolvedValue(null);
    getDownloadDirectoryName.mockResolvedValue(BROWSER_DOWNLOADS_MODE);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ticket: "browser-download-ticket" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(() => {});

    await createHttpServices().fileSystem.saveCompletedFile(
      "job-1",
      "video.mp4",
      "C:\\storage\\video.mp4",
    );

    expect(fetchMock).toHaveBeenCalledOnce();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/v1/files/download-session",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ path: "C:\\storage\\video.mp4" }),
      }),
    );
    expect(click).toHaveBeenCalledOnce();
    expect(writeDeviceFile).not.toHaveBeenCalled();
  });

  it("streams native downloads into shared MediaDock storage before releasing the backend copy", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    getSupabaseSession.mockResolvedValue({ access_token: "test-access-token" });
    getDownloadDirectoryName.mockResolvedValue(NATIVE_DOCUMENTS_MODE);
    getMediaDockRelativePath.mockReturnValue("MediaDock/videos/video.mp4");
    getMediaDockRelativeDirectory.mockReturnValue("videos");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ticket: "native-download-ticket" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "saved" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await createHttpServices().fileSystem.saveCompletedFile(
      "job-1",
      "video.mp4",
      "C:\\storage\\video.mp4",
      "./Video",
    );

    expect(downloadToDownloads).toHaveBeenCalledWith({
      url: "/api/v1/files/open/native-download-ticket",
      filename: "video.mp4",
      relativeDirectory: "videos",
    });
    expect(downloadFile).not.toHaveBeenCalled();
    expect(makeDirectory).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "/api/v1/downloads/job-1/device-saved",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ filename: "MediaDock/videos/video.mp4" }),
      }),
    );
    expect(writeDeviceFile).not.toHaveBeenCalled();
  });

  it("keeps the backend file when the shared-storage download fails", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    getSupabaseSession.mockResolvedValue({ access_token: "test-access-token" });
    getDownloadDirectoryName.mockResolvedValue(NATIVE_DOCUMENTS_MODE);
    getMediaDockRelativePath.mockReturnValue("MediaDock/videos/video.mp4");
    getMediaDockRelativeDirectory.mockReturnValue("videos");
    downloadToDownloads.mockRejectedValue(new Error("Storage write failed"));
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ticket: "native-download-ticket" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      createHttpServices().fileSystem.saveCompletedFile(
        "job-1",
        "video.mp4",
        "C:\\storage\\video.mp4",
      ),
    ).rejects.toThrow("Storage write failed");

    expect(downloadToDownloads).toHaveBeenCalledOnce();
    expect(downloadFile).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("downloads a file already stored in the selected device folder", async () => {
    const storedFile = new File(["media bytes"], "mix.mp3");
    readDeviceFile.mockResolvedValue(storedFile);
    const createObjectURL = vi.fn().mockReturnValue("blob:stored-media");
    vi.stubGlobal("URL", {
      createObjectURL,
      revokeObjectURL: vi.fn(),
    });
    vi.useFakeTimers();
    const clickedLinks: HTMLAnchorElement[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      clickedLinks.push(this);
    });

    await createHttpServices().fileSystem.downloadFile(
      "lib-1",
      "Audio/Test DJ/mix.mp3",
    );
    vi.runOnlyPendingTimers();

    expect(readDeviceFile).toHaveBeenCalledWith("Audio/Test DJ/mix.mp3");
    expect(createObjectURL).toHaveBeenCalledWith(storedFile);
    expect(clickedLinks).toHaveLength(1);
    expect(clickedLinks[0]?.href).toBe("blob:stored-media");
    expect(clickedLinks[0]?.download).toBe("mix.mp3");
  });
});
