import type { AppServices } from "./contracts.ts";
import { getServices } from "./index.ts";
import { ServiceError } from "./errors.ts";
import type { MediaKind, MediaPlaybackSource } from "./types.ts";

type PlaybackServices = {
  fileSystem: Pick<AppServices["fileSystem"], "openFile">;
  media: Pick<AppServices["media"], "analyze" | "getPlaybackSource">;
};

export type LibraryPlaybackItem = {
  id: string;
  filename: string;
  kind: MediaKind;
  filePath?: string;
  sourceUrl?: string;
};

const OFFLINE_MEDIA_MESSAGE =
  "This media is not available on this device. Connect to the internet to watch or download it again.";

export async function openLibraryMedia(
  item: LibraryPlaybackItem,
  services: PlaybackServices = getServices(),
): Promise<MediaPlaybackSource | null> {
  const openAvailableFile = async (filePath?: string) => {
    try {
      return await services.fileSystem.openFile(
        item.id,
        item.filename,
        filePath,
      );
    } catch (error) {
      if (error instanceof ServiceError && error.code === "NOT_FOUND") {
        return null;
      }
      throw error;
    }
  };

  const localSource = await openAvailableFile();
  if (localSource) return localSource;

  if (typeof navigator !== "undefined" && !navigator.onLine) {
    throw new ServiceError("NETWORK", OFFLINE_MEDIA_MESSAGE);
  }

  if (item.filePath) {
    try {
      const serverSource = await openAvailableFile(item.filePath);
      if (serverSource) return serverSource;
    } catch (error) {
      if (error instanceof ServiceError && error.code === "NETWORK") {
        throw new ServiceError("NETWORK", OFFLINE_MEDIA_MESSAGE);
      }
      throw error;
    }
  }

  if (!item.sourceUrl) {
    throw new ServiceError(
      "NOT_FOUND",
      "This media is not available on this device and its original source link is missing.",
    );
  }

  try {
    const media = await services.media.analyze(item.sourceUrl);
    try {
      return await services.media.getPlaybackSource(media.id, item.kind);
    } catch (error) {
      if (error instanceof ServiceError && error.code === "NOT_FOUND") {
        throw new ServiceError(
          "UNAVAILABLE",
          "Online playback is not available on the current backend. Deploy the backend version that includes the media preview routes, then try again.",
        );
      }
      throw error;
    }
  } catch (error) {
    if (error instanceof ServiceError && error.code === "NETWORK") {
      throw new ServiceError("NETWORK", OFFLINE_MEDIA_MESSAGE);
    }
    throw error;
  }
}
