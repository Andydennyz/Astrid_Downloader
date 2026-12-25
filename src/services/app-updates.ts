export type AppUpdateManifest = {
  versionCode: number;
  versionName: string;
  downloadUrl: string;
  releaseNotes?: string;
};

export function parseAppUpdateManifest(value: unknown): AppUpdateManifest {
  if (!value || typeof value !== "object") {
    throw new Error("The update manifest is not a valid JSON object.");
  }

  const manifest = value as Record<string, unknown>;
  if (
    !Number.isSafeInteger(manifest.versionCode) ||
    (manifest.versionCode as number) < 1 ||
    typeof manifest.versionName !== "string" ||
    !/^\d+\.\d+\.\d+$/.test(manifest.versionName) ||
    typeof manifest.downloadUrl !== "string"
  ) {
    throw new Error(
      "The update manifest is missing valid version or download details.",
    );
  }

  let downloadUrl: URL;
  try {
    downloadUrl = new URL(manifest.downloadUrl);
  } catch {
    throw new Error("The update download link is invalid.");
  }
  if (downloadUrl.protocol !== "https:") {
    throw new Error("The update download link must use HTTPS.");
  }

  if (
    manifest.releaseNotes !== undefined &&
    typeof manifest.releaseNotes !== "string"
  ) {
    throw new Error("The update release notes must be text.");
  }

  return {
    versionCode: manifest.versionCode as number,
    versionName: manifest.versionName,
    downloadUrl: downloadUrl.toString(),
    ...(typeof manifest.releaseNotes === "string"
      ? { releaseNotes: manifest.releaseNotes }
      : {}),
  };
}

export async function checkForAppUpdate(installedVersionCode: number) {
  const updateManifestUrl = (
    import.meta.env.VITE_ANDROID_UPDATE_MANIFEST_URL as string | undefined
  )?.trim();
  if (!updateManifestUrl) {
    return { configured: false as const };
  }

  let manifestUrl: URL;
  try {
    manifestUrl = new URL(updateManifestUrl);
  } catch {
    throw new Error("The update manifest URL is invalid.");
  }
  if (manifestUrl.protocol !== "https:") {
    throw new Error("The update manifest URL must use HTTPS.");
  }

  const response = await fetch(manifestUrl);
  if (!response.ok) {
    throw new Error(`Could not check for updates (HTTP ${response.status}).`);
  }

  const manifest = parseAppUpdateManifest(await response.json());
  return {
    configured: true as const,
    manifest,
    hasUpdate: manifest.versionCode > installedVersionCode,
  };
}
