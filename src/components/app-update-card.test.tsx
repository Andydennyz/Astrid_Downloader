import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppUpdateCard } from "./app-update-card.tsx";

const mocks = vi.hoisted(() => ({
  getInfo: vi.fn(),
  getPlatform: vi.fn(),
  checkForAppUpdate: vi.fn(),
  requestDownloadNotificationPermission: vi.fn(),
  downloadToDownloads: vi.fn(),
  installDownloadedApk: vi.fn(),
}));

vi.mock("@capacitor/app", () => ({
  App: { getInfo: mocks.getInfo },
}));

vi.mock("@capacitor/core", () => ({
  Capacitor: { getPlatform: mocks.getPlatform },
}));

vi.mock("@/services/app-updates.ts", () => ({
  checkForAppUpdate: mocks.checkForAppUpdate,
}));

vi.mock("@/services/native-storage.ts", () => ({
  requestDownloadNotificationPermission:
    mocks.requestDownloadNotificationPermission,
  downloadToDownloads: mocks.downloadToDownloads,
  installDownloadedApk: mocks.installDownloadedApk,
}));

describe("AppUpdateCard", () => {
  beforeEach(() => {
    mocks.getInfo.mockResolvedValue({ build: "12", version: "1.0.11" });
    mocks.getPlatform.mockReturnValue("android");
    mocks.requestDownloadNotificationPermission.mockResolvedValue({
      granted: true,
    });
    mocks.checkForAppUpdate.mockResolvedValue({
      hasUpdate: false,
      manifest: {
        versionCode: 12,
        versionName: "1.0.11",
        downloadUrl: "https://example.com/Media-dock.apk",
        source: "github",
      },
    });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("automatically checks on entry and lets the user check again", async () => {
    render(<AppUpdateCard />);

    const checkButton = await screen.findByRole("button", {
      name: "Check for updates",
    });
    await waitFor(() =>
      expect(mocks.checkForAppUpdate).toHaveBeenCalledTimes(1),
    );

    fireEvent.click(checkButton);

    await waitFor(() =>
      expect(mocks.checkForAppUpdate).toHaveBeenCalledTimes(2),
    );
    expect(screen.getByRole("status")).toHaveTextContent(
      "MediaDock 1.0.11 is up to date (checked via GitHub Releases).",
    );
  });

  it("continues downloading when notification permission is denied", async () => {
    mocks.checkForAppUpdate.mockResolvedValue({
      hasUpdate: true,
      manifest: {
        versionCode: 13,
        versionName: "1.0.12",
        downloadUrl:
          "https://github.com/Andydennyz/Astrid_Downloader/releases/download/v1.0.12/Media-dock.apk",
        source: "github",
      },
    });
    mocks.requestDownloadNotificationPermission.mockResolvedValue({
      granted: false,
    });
    mocks.downloadToDownloads.mockResolvedValue({ path: "downloaded" });
    mocks.installDownloadedApk.mockResolvedValue({ started: true });

    render(<AppUpdateCard />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Download update" }),
    );

    await waitFor(() => {
      expect(
        mocks.requestDownloadNotificationPermission,
      ).toHaveBeenCalledOnce();
      expect(mocks.downloadToDownloads).toHaveBeenCalledWith({
        url: "https://github.com/Andydennyz/Astrid_Downloader/releases/download/v1.0.12/Media-dock.apk",
        filename: "MediaDock-13.apk",
        relativeDirectory: "Updates",
        appUpdate: true,
      });
    });
    expect(mocks.installDownloadedApk).toHaveBeenCalledWith({
      relativePath: "Updates/MediaDock-13.apk",
    });
  });
});
