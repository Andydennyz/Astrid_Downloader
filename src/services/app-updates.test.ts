import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkForAppUpdate,
  parseAppUpdateManifest,
  parseGitHubRelease,
} from "./app-updates.ts";

function githubRelease(versionCode: number, versionName: string) {
  return {
    tag_name: `v${versionName}`,
    body: `Android release ${versionName} (version code ${versionCode}).`,
    draft: false,
    prerelease: false,
    assets: [
      {
        name: "Media-dock.apk",
        browser_download_url: `https://github.com/Andydennyz/Astrid_Downloader/releases/download/v${versionName}/Media-dock.apk`,
      },
    ],
  };
}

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
        new Response(JSON.stringify(githubRelease(12, "1.0.11")), {
          status: 200,
        }),
      ),
    );

    await expect(checkForAppUpdate(11)).resolves.toMatchObject({
      hasUpdate: true,
      manifest: { source: "github", versionCode: 12 },
    });
  });

  it("uses the public GitHub version metadata when the release API is rate-limited", async () => {
    vi.stubEnv("VITE_ANDROID_UPDATE_MANIFEST_URL", "");
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response('{"message":"API rate limit exceeded"}', { status: 403 }),
      )
      .mockResolvedValueOnce(
        new Response("VERSION_CODE=13\nVERSION_NAME=1.0.12\n", {
          status: 200,
        }),
      );
    vi.stubGlobal("fetch", fetchMock);

    await expect(checkForAppUpdate(12)).resolves.toMatchObject({
      hasUpdate: true,
      manifest: {
        source: "github",
        versionCode: 13,
        versionName: "1.0.12",
        downloadUrl:
          "https://github.com/Andydennyz/Astrid_Downloader/releases/download/v1.0.12/Media-dock.apk",
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://raw.githubusercontent.com/Andydennyz/Astrid_Downloader/version/android-apk-supabase/android/version.properties",
      { cache: "no-store" },
    );
  });

  it("prefers a newer GitHub release over the website manifest", async () => {
    vi.stubEnv(
      "VITE_ANDROID_UPDATE_MANIFEST_URL",
      "https://downloads.example.com/mediadock/latest.json",
    );
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(githubRelease(13, "1.0.12")), {
        status: 200,
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await expect(checkForAppUpdate(11)).resolves.toMatchObject({
      hasUpdate: true,
      manifest: { source: "github", versionCode: 13 },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uses the website when GitHub has no newer version", async () => {
    vi.stubEnv(
      "VITE_ANDROID_UPDATE_MANIFEST_URL",
      "https://downloads.example.com/mediadock/latest.json",
    );
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify(githubRelease(12, "1.0.11")), {
            status: 200,
          }),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              versionCode: 13,
              versionName: "1.0.12",
              downloadUrl: "https://downloads.example.com/MediaDock.apk",
            }),
            { status: 200 },
          ),
        ),
    );

    await expect(checkForAppUpdate(12)).resolves.toMatchObject({
      hasUpdate: true,
      manifest: { source: "website", versionCode: 13 },
    });
  });

  it("uses the website when the GitHub request fails", async () => {
    vi.stubEnv(
      "VITE_ANDROID_UPDATE_MANIFEST_URL",
      "https://downloads.example.com/mediadock/latest.json",
    );
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response("Unavailable", { status: 503 }))
        .mockResolvedValueOnce(new Response("Not found", { status: 404 }))
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              versionCode: 13,
              versionName: "1.0.12",
              downloadUrl: "https://downloads.example.com/MediaDock.apk",
            }),
            { status: 200 },
          ),
        ),
    );

    await expect(checkForAppUpdate(11)).resolves.toMatchObject({
      hasUpdate: true,
      manifest: { source: "website", versionCode: 13 },
    });
  });

  it("keeps the successful GitHub result when the website check fails", async () => {
    vi.stubEnv(
      "VITE_ANDROID_UPDATE_MANIFEST_URL",
      "https://downloads.example.com/mediadock/latest.json",
    );
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify(githubRelease(12, "1.0.11")), {
            status: 200,
          }),
        )
        .mockResolvedValueOnce(new Response("Unavailable", { status: 503 })),
    );

    await expect(checkForAppUpdate(12)).resolves.toMatchObject({
      hasUpdate: false,
      manifest: { source: "github", versionCode: 12 },
    });
  });
});
