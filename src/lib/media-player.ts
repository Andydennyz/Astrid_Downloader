import type { MediaInfo } from "@/services/types.ts";

export type PlaybackMode = "auto" | "direct" | "hls";
export type MediaElementType = "audio" | "video";

export type RemoteMediaSource = {
  url: string;
  isHls: boolean;
  element: MediaElementType;
  playbackId?: string;
  sourceUrl?: string;
  creator?: string;
  thumbnailUrl?: string;
  mediaInfo?: MediaInfo;
  lyrics?: string;
  channelNumber?: string;
  channelGroup?: string;
};

const AUDIO_EXTENSIONS = new Set([
  "aac",
  "flac",
  "m4a",
  "mp3",
  "oga",
  "ogg",
  "opus",
  "wav",
  "weba",
  "wma",
]);

export function prepareRemoteMediaSource(
  input: string,
  mode: PlaybackMode = "auto",
): RemoteMediaSource {
  const value = input.trim();
  if (!value) {
    throw new Error("Enter a video or stream URL.");
  }

  if (
    value.startsWith("/") ||
    /^\/storage\/emulated\/\d+\//i.test(value) ||
    /^content:\/\//i.test(value)
  ) {
    throw new Error(
      "Device file paths cannot be opened as web URLs. Choose the file with “Choose local media” or open it from Device Media.",
    );
  }

  const explicitScheme = value
    .match(/^([a-z][a-z\d+.-]*):/i)?.[1]
    ?.toLowerCase();
  if (
    explicitScheme &&
    explicitScheme !== "http" &&
    explicitScheme !== "https"
  ) {
    throw new Error(
      "Only HTTP and HTTPS links can be opened here. Use the file picker for media stored on this device.",
    );
  }

  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
  } catch {
    throw new Error("Enter a valid HTTP or HTTPS media URL.");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only HTTP and HTTPS media URLs are supported.");
  }

  const pathname = url.pathname.toLowerCase();
  if (/\.(?:html?|php|aspx?)$/.test(pathname)) {
    throw new Error(
      "This URL looks like a webpage or download page, not a playable media stream. Use a direct URL that serves the video/audio itself.",
    );
  }

  const extension = pathname.split(".").pop() ?? "";
  const isHls = mode === "hls" || (mode === "auto" && extension === "m3u8");
  return {
    url: url.href,
    isHls,
    element: AUDIO_EXTENSIONS.has(extension) ? "audio" : "video",
    sourceUrl: url.href,
  };
}

export function getMediaPlaybackErrorMessage(
  error: Pick<MediaError, "code"> | null | undefined,
): string {
  switch (error?.code) {
    case 1:
      return "Playback was interrupted before the media finished loading.";
    case 2:
      return "The media could not be fetched. Check the connection and that the server permits playback from MediaDock.";
    case 3:
      return "The media was downloaded but could not be decoded. Its container or audio/video codec may not be supported by this device.";
    case 4:
      return "This source is not playable here. It may be a webpage or playlist rather than a direct stream, use an unsupported format/codec, require authorization, or block cross-origin playback.";
    default:
      return "This source could not be played. Use a direct media stream or choose a supported local file.";
  }
}
