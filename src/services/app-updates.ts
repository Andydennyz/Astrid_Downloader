export type AppUpdateManifest = {
  versionCode: number;
  versionName: string;
  downloadUrl: string;
  releaseNotes?: string;
  source: "website" | "github";
};

const GITHUB_LATEST_RELEASE_URL =
  "https://api.github.com/repos/Andydennyz/Astrid_Downloader/releases/latest";
const GITHUB_VERSION_PROPERTIES_URL =
  "https://raw.githubusercontent.com/Andydennyz/Astrid_Downloader/version/android-apk-supabase/android/version.properties";
const GITHUB_APK_ASSET_NAME = "Media-dock.apk";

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
    source: "website",
    ...(typeof manifest.releaseNotes === "string"
      ? { releaseNotes: manifest.releaseNotes }
      : {}),
  };
}

export function parseGitHubRelease(value: unknown): AppUpdateManifest {
  if (!value || typeof value !== "object") {
    throw new Error("The GitHub release response is not a valid JSON object.");
  }

  const release = value as Record<string, unknown>;
  if (release.draft === true || release.prerelease === true) {
    throw new Error(
      "The latest GitHub release is not a stable published release.",
    );
  }

  const tagMatch =
    typeof release.tag_name === "string"
      ? /^v?(\d+\.\d+\.\d+)$/.exec(release.tag_name)
      : null;
  if (!tagMatch) {
    throw new Error(
      "The latest GitHub release tag must use major.minor.patch format.",
    );
  }

  const versionCodeMatch =
    typeof release.body === "string"
      ? /version[\s_-]*code\s*[:=]?\s*(\d+)/i.exec(release.body)
      : null;
  const versionCode = versionCodeMatch
    ? Number(versionCodeMatch[1])
    : Number.NaN;
  if (!Number.isSafeInteger(versionCode) || versionCode < 1) {
    throw new Error(
      "The GitHub release notes must include its Android version code.",
    );
  }

  const assets = Array.isArray(release.assets) ? release.assets : [];
  const apk = assets.find(
    (asset: unknown) =>
      asset &&
      typeof asset === "object" &&
      (asset as Record<string, unknown>).name === GITHUB_APK_ASSET_NAME,
  ) as Record<string, unknown> | undefined;
  if (typeof apk?.browser_download_url !== "string") {
    throw new Error(
      `The latest GitHub release does not include ${GITHUB_APK_ASSET_NAME}.`,
    );
  }

  let downloadUrl: URL;
  try {
    downloadUrl = new URL(apk.browser_download_url);
  } catch {
    throw new Error("The GitHub APK download link is invalid.");
  }
  if (
    downloadUrl.protocol !== "https:" ||
    downloadUrl.hostname !== "github.com"
  ) {
    throw new Error("The GitHub APK download link is not a trusted HTTPS URL.");
  }

  return {
    versionCode,
    versionName: tagMatch[1],
    downloadUrl: downloadUrl.toString(),
    ...(typeof release.body === "string" && release.body.trim()
      ? { releaseNotes: release.body.trim() }
      : {}),
    source: "github",
  };
}

async function fetchGitHubRelease(): Promise<AppUpdateManifest> {
  const response = await fetch(GITHUB_LATEST_RELEASE_URL, {
    headers: {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!response.ok) {
    throw new Error(
      `Could not check GitHub Releases (HTTP ${response.status}).`,
    );
  }
  return parseGitHubRelease(await response.json());
}

function parseGitHubVersionProperties(text: string): AppUpdateManifest {
  const versionCodeMatch = /^\s*VERSION_CODE\s*=\s*(\d+)\s*$/m.exec(text);
  const versionNameMatch = /^\s*VERSION_NAME\s*=\s*(\d+\.\d+\.\d+)\s*$/m.exec(
    text,
  );
  const versionCode = versionCodeMatch
    ? Number(versionCodeMatch[1])
    : Number.NaN;
  const versionName = versionNameMatch?.[1];
  if (!Number.isSafeInteger(versionCode) || versionCode < 1 || !versionName) {
    throw new Error(
      "The GitHub version properties do not contain a valid Android version.",
    );
  }

  return {
    versionCode,
    versionName,
    downloadUrl: `https://github.com/Andydennyz/Astrid_Downloader/releases/download/v${versionName}/${GITHUB_APK_ASSET_NAME}`,
    source: "github",
  };
}

async function fetchGitHubVersionProperties(): Promise<AppUpdateManifest> {
  const response = await fetch(GITHUB_VERSION_PROPERTIES_URL, {
    cache: "no-store",
  });
  if (!response.ok) {
    throw new Error(
      `Could not read GitHub version metadata (HTTP ${response.status}).`,
    );
  }
  return parseGitHubVersionProperties(await response.text());
}

async function fetchWebsiteManifest(
  manifestUrlValue: string,
): Promise<AppUpdateManifest> {
  let manifestUrl: URL;
  try {
    manifestUrl = new URL(manifestUrlValue);
  } catch {
    throw new Error("The update manifest URL is invalid.");
  }
  if (manifestUrl.protocol !== "https:") {
    throw new Error("The update manifest URL must use HTTPS.");
  }

  const response = await fetch(manifestUrl);
  if (!response.ok) {
    throw new Error(
      `Could not check for website updates (HTTP ${response.status}).`,
    );
  }
  return parseAppUpdateManifest(await response.json());
}

export async function checkForAppUpdate(installedVersionCode: number) {
  const updateManifestUrl = (
    import.meta.env.VITE_ANDROID_UPDATE_MANIFEST_URL as string | undefined
  )?.trim();
  let githubManifest: AppUpdateManifest | undefined;
  let githubError: unknown;

  try {
    githubManifest = await fetchGitHubRelease();
  } catch (error) {
    try {
      githubManifest = await fetchGitHubVersionProperties();
    } catch (metadataError) {
      const releaseMessage =
        error instanceof Error ? error.message : String(error);
      const metadataMessage =
        metadataError instanceof Error
          ? metadataError.message
          : String(metadataError);
      githubError = new Error(
        `GitHub Releases check failed: ${releaseMessage} GitHub version metadata fallback failed: ${metadataMessage}`,
        { cause: metadataError },
      );
    }
  }

  if (githubManifest && githubManifest.versionCode > installedVersionCode) {
    return { manifest: githubManifest, hasUpdate: true };
  }

  if (!updateManifestUrl) {
    if (githubManifest) {
      return { manifest: githubManifest, hasUpdate: false };
    }
    throw githubError;
  }

  let websiteManifest: AppUpdateManifest | undefined;
  try {
    websiteManifest = await fetchWebsiteManifest(updateManifestUrl);
    if (websiteManifest.versionCode > installedVersionCode) {
      return { manifest: websiteManifest, hasUpdate: true };
    }
  } catch (websiteError) {
    if (!githubManifest) {
      const githubMessage =
        githubError instanceof Error
          ? githubError.message
          : String(githubError);
      const websiteMessage =
        websiteError instanceof Error
          ? websiteError.message
          : String(websiteError);
      throw new Error(
        `GitHub update check failed: ${githubMessage} Website fallback failed: ${websiteMessage}`,
        { cause: websiteError },
      );
    }
  }

  if (githubManifest) {
    return { manifest: githubManifest, hasUpdate: false };
  }
  if (websiteManifest) {
    return { manifest: websiteManifest, hasUpdate: false };
  }

  throw new Error("No update source returned a valid release.");
}
