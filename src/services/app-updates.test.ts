import { afterEach, describe, expect, it, vi } from "vitest";
import { checkForAppUpdate, parseAppUpdateManifest } from "./app-updates.ts";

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

describe("checkForAppUpdate", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("reports when update checking is not configured", async () => {
    vi.stubEnv("VITE_ANDROID_UPDATE_MANIFEST_URL", "");

    await expect(checkForAppUpdate(11)).resolves.toEqual({
      configured: false,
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
      configured: true,
      hasUpdate: true,
      manifest: { versionCode: 12 },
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
      configured: true,
      hasUpdate: false,
    });
  });
});
