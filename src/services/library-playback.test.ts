import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppServices } from "./contracts.ts";
import { ServiceError } from "./errors.ts";
import {
  openLibraryMedia,
  type LibraryPlaybackItem,
} from "./library-playback.ts";

type PlaybackServices = {
  fileSystem: Pick<AppServices["fileSystem"], "openFile">;
  media: Pick<AppServices["media"], "analyze" | "getPlaybackSource">;
};

const item: LibraryPlaybackItem = {
  id: "library-item-1",
  filename: "saved.mp3",
  kind: "audio",
  sourceUrl: "https://example.com/saved-media",
};

function createServices(): PlaybackServices {
  return {
    fileSystem: {
      openFile: vi.fn(),
    },
    media: {
      analyze: vi.fn(),
      getPlaybackSource: vi.fn(),
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("openLibraryMedia", () => {
  it("uses the saved device file when it is available", async () => {
    const services = createServices();
    const itemWithServerPath = {
      ...item,
      filePath: "/backend/storage/saved.mp3",
    };
    const localSource = {
      url: "file:///saved.mp3",
      title: "saved.mp3",
      element: "audio" as const,
      isHls: false,
    };
    vi.mocked(services.fileSystem.openFile).mockResolvedValue(localSource);

    await expect(openLibraryMedia(itemWithServerPath, services)).resolves.toEqual(
      localSource,
    );
    expect(services.fileSystem.openFile).toHaveBeenCalledWith(
      item.id,
      item.filename,
      undefined,
    );
    expect(services.media.analyze).not.toHaveBeenCalled();
  });

  it("uses the backend copy when the device copy is missing", async () => {
    const services = createServices();
    const serverSource = {
      url: "/api/v1/files/open/ticket",
      title: "saved.mp3",
      element: "audio" as const,
      isHls: false,
    };
    vi.mocked(services.fileSystem.openFile)
      .mockRejectedValueOnce(
        new ServiceError("NOT_FOUND", "Missing device media"),
      )
      .mockResolvedValueOnce(serverSource);

    await expect(
      openLibraryMedia(
        { ...item, filePath: "/backend/storage/saved.mp3" },
        services,
      ),
    ).resolves.toEqual(serverSource);
    expect(services.fileSystem.openFile).toHaveBeenNthCalledWith(
      1,
      item.id,
      item.filename,
      undefined,
    );
    expect(services.fileSystem.openFile).toHaveBeenNthCalledWith(
      2,
      item.id,
      item.filename,
      "/backend/storage/saved.mp3",
    );
    expect(services.media.analyze).not.toHaveBeenCalled();
  });

  it("streams a missing device file from its stored source metadata", async () => {
    const services = createServices();
    const itemWithServerPath = {
      ...item,
      filePath: "/backend/storage/saved.mp3",
    };
    const playbackSource = {
      url: "/api/v1/media/preview-stream/ticket",
      title: "Saved track",
      element: "audio" as const,
      isHls: false,
    };
    vi.mocked(services.fileSystem.openFile).mockRejectedValue(
      new ServiceError("NOT_FOUND", "Missing device media"),
    );
    vi.mocked(services.media.analyze).mockResolvedValue({
      id: "analyzed-source",
      sourceUrl: item.sourceUrl ?? "",
      platform: "other",
      title: "Saved track",
      creator: "Artist",
      durationSec: 60,
      thumbnailUrl: "",
      uploadedAt: "",
      formats: [],
    });
    vi.mocked(services.media.getPlaybackSource).mockResolvedValue(
      playbackSource,
    );

    await expect(
      openLibraryMedia(itemWithServerPath, services),
    ).resolves.toEqual(
      playbackSource,
    );
    expect(services.fileSystem.openFile).toHaveBeenNthCalledWith(
      1,
      item.id,
      item.filename,
      undefined,
    );
    expect(services.fileSystem.openFile).toHaveBeenNthCalledWith(
      2,
      item.id,
      item.filename,
      "/backend/storage/saved.mp3",
    );
    expect(services.media.analyze).toHaveBeenCalledWith(item.sourceUrl);
    expect(services.media.getPlaybackSource).toHaveBeenCalledWith(
      "analyzed-source",
      item.kind,
    );
  });

  it("asks the user to connect when the device file is missing and the app is offline", async () => {
    const services = createServices();
    vi.stubGlobal("navigator", { onLine: false });
    vi.mocked(services.fileSystem.openFile).mockRejectedValue(
      new ServiceError("NOT_FOUND", "Missing device media"),
    );

    await expect(openLibraryMedia(item, services)).rejects.toMatchObject({
      code: "NETWORK",
      message:
        "This media is not available on this device. Connect to the internet to watch or download it again.",
    });
    expect(services.media.analyze).not.toHaveBeenCalled();
  });

  it("translates an unavailable source connection into the offline guidance", async () => {
    const services = createServices();
    vi.mocked(services.fileSystem.openFile).mockResolvedValue(null);
    vi.mocked(services.media.analyze).mockRejectedValue(
      new ServiceError("NETWORK", "The online service is unavailable."),
    );

    await expect(openLibraryMedia(item, services)).rejects.toMatchObject({
      code: "NETWORK",
      message:
        "This media is not available on this device. Connect to the internet to watch or download it again.",
    });
  });

  it("explains when the backend has not deployed online media preview routes", async () => {
    const services = createServices();
    vi.mocked(services.fileSystem.openFile).mockResolvedValue(null);
    vi.mocked(services.media.analyze).mockResolvedValue({
      id: "analyzed-source",
      sourceUrl: item.sourceUrl ?? "",
      platform: "other",
      title: "Saved track",
      creator: "Artist",
      durationSec: 60,
      thumbnailUrl: "",
      uploadedAt: "",
      formats: [],
    });
    vi.mocked(services.media.getPlaybackSource).mockRejectedValue(
      new ServiceError("NOT_FOUND", "Not Found"),
    );

    await expect(openLibraryMedia(item, services)).rejects.toMatchObject({
      code: "UNAVAILABLE",
      message: expect.stringContaining(
        "Deploy the backend version that includes the media preview routes",
      ),
    });
  });
});
