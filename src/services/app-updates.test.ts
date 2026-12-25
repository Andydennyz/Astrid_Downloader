import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkForAppUpdate,
  parseAppUpdateManifest,
  parseGitHubRelease,
} from "./app-updates.ts";

describe("parseAppUpdateManifest", () => {
  it("accepts a valid HTTPS APK manifest", () => {
    expect(
      parseAppUpdateManifest({
        versionCode: 12,
        versionName: "1.0.11",
        downloadUrl: "https://downloads.example.com/MediaDock.apk",
        releaseNotes: "Improvements and fixes",
      }),
    ).toEqual({
      versionCode: 12,
      versionName: "1.0.11",
      downloadUrl: "https://downloads.example.com/MediaDock.apk",
      releaseNotes: "Improvements and fixes",
      source: "website",
    });
  });

  it("rejects malformed or insecure download details", () => {
    expect(() =>
      parseAppUpdateManifest({
        versionCode: 12,
        versionName: "1.0.11",
        downloadUrl: "http://downloads.example.com/MediaDock.apk",
      }),
    ).toThrow("must use HTTPS");

    expect(() =>
      parseAppUpdateManifest({
        versionCode: 12,
        versionName: "next",
        downloadUrl: "https://downloads.example.com/MediaDock.apk",
      }),
    ).toThrow("missing valid version");
  });
});

describe("parseGitHubRelease", () => {
  it("reads version metadata and the APK asset from a published release", () => {
    expect(
      parseGitHubRelease({
        tag_name: "v1.0.11",
        body: "Android release 1.0.11 (version code 12). Improvements and fixes.",
        draft: false,
        prerelease: false,
        assets: [
          {
            name: "Media-dock.apk",
            browser_download_url:
              "https://github.com/Andydennyz/Astrid_Downloader/releases/download/v1.0.11/Media-dock.apk",
          },
        ],
      }),
    ).toMatchObject({
      versionCode: 12,
      versionName: "1.0.11",
      downloadUrl:
        "https://github.com/Andydennyz/Astrid_Downloader/releases/download/v1.0.11/Media-dock.apk",
      source: "github",
    });
  });

  it("requires a version code and the expected APK asset", () => {
    expect(() =>
      parseGitHubRelease({
        tag_name: "v1.0.11",
        body: "Improvements and fixes.",
        assets: [],
      }),
    ).toThrow("must include its Android version code");
  });
});

describe("checkForAppUpdate", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("uses GitHub Releases when no website manifest is configured", async () => {
    vi.stubEnv("VITE_ANDROID_UPDATE_MANIFEST_URL", "");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            tag_name: "v1.0.11",
            body: "Android release 1.0.11 (version code 12).",
            draft: false,
            prerelease: false,
            assets: [
              {
                name: "Media-dock.apk",
                browser_download_url:
                  "https://github.com/Andydennyz/Astrid_Downloader/releases/download/v1.0.11/Media-dock.apk",
              },
            ],
          }),
          { status: 200 },
        ),
      ),
    );

    await expect(checkForAppUpdate(11)).resolves.toMatchObject({
      hasUpdate: true,
      manifest: { source: "github", versionCode: 12 },
    });
  });

  it("reports when the hosted version is newer than the installed build", async () => {
    vi.stubEnv(
      "VITE_ANDROID_UPDATE_MANIFEST_URL",
      "https://downloads.example.com/mediadock/latest.json",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            versionCode: 12,
            versionName: "1.0.11",
            downloadUrl: "https://downloads.example.com/MediaDock.apk",
          }),
          { status: 200 },
        ),
      ),
    );

    await expect(checkForAppUpdate(11)).resolves.toMatchObject({
      hasUpdate: true,
      manifest: { source: "website", versionCode: 12 },
    });
  });

  it("falls back to GitHub Releases when the website check fails", async () => {
    vi.stubEnv(
      "VITE_ANDROID_UPDATE_MANIFEST_URL",
      "https://downloads.example.com/mediadock/latest.json",
    );
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response("Unavailable", { status: 503 }))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              tag_name: "v1.0.11",
              body: "Android release 1.0.11 (version code 12).",
              draft: false,
              prerelease: false,
              assets: [
                {
                  name: "Media-dock.apk",
                  browser_download_url:
                    "https://github.com/Andydennyz/Astrid_Downloader/releases/download/v1.0.11/Media-dock.apk",
                },
              ],
            }),
            { status: 200 },
          ),
        ),
    );

    await expect(checkForAppUpdate(11)).resolves.toMatchObject({
      hasUpdate: true,
      manifest: { source: "github", versionCode: 12 },
    });
  });

  it("does not offer an update when the hosted build is not newer", async () => {
    vi.stubEnv(
      "VITE_ANDROID_UPDATE_MANIFEST_URL",
      "https://downloads.example.com/mediadock/latest.json",
    );
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            versionCode: 11,
            versionName: "1.0.10",
            downloadUrl: "https://downloads.example.com/MediaDock.apk",
          }),
          { status: 200 },
        ),
      ),
    );

    await expect(checkForAppUpdate(11)).resolves.toMatchObject({
      hasUpdate: false,
      manifest: { source: "website" },
    });
  });
});
