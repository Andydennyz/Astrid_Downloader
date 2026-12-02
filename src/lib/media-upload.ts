const DEFAULT_MAX_UPLOAD_BYTES = 5_048_000_000;
const configuredMaxUploadBytes = Number(
  import.meta.env.VITE_MAX_VIDEO_UPLOAD_BYTES,
);

export const MAX_MEDIA_UPLOAD_BYTES =
  Number.isSafeInteger(configuredMaxUploadBytes) && configuredMaxUploadBytes > 0
    ? configuredMaxUploadBytes
    : DEFAULT_MAX_UPLOAD_BYTES;

export const MAX_MEDIA_UPLOAD_LABEL = `${new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 2,
}).format(MAX_MEDIA_UPLOAD_BYTES / 1_000_000)} MB`;
