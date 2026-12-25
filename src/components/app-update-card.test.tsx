import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppUpdateCard } from "./app-update-card.tsx";

const mocks = vi.hoisted(() => ({
  getInfo: vi.fn(),
  getPlatform: vi.fn(),
  checkForAppUpdate: vi.fn(),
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
  downloadToDownloads: mocks.downloadToDownloads,
  installDownloadedApk: mocks.installDownloadedApk,
}));

describe("AppUpdateCard", () => {
  beforeEach(() => {
    mocks.getInfo.mockResolvedValue({ build: "12", version: "1.0.11" });
    mocks.getPlatform.mockReturnValue("android");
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
});
