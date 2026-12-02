import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Capacitor } from "@capacitor/core";

const { clipboardReadText, clipboardReadSupportedUrl, validateUrl, toastInfo } =
  vi.hoisted(() => ({
    clipboardReadText: vi.fn(),
    clipboardReadSupportedUrl: vi.fn(),
    validateUrl: vi.fn(),
    toastInfo: vi.fn(),
  }));

vi.mock("@/services/index.ts", () => ({
  getServices: () => ({
    clipboard: {
      readText: clipboardReadText,
      readSupportedUrl: clipboardReadSupportedUrl,
    },
    media: { validateUrl },
  }),
}));

vi.mock("sonner", () => ({
  toast: { info: toastInfo, error: vi.fn() },
}));

import UrlBar from "./url-bar.tsx";

beforeEach(() => {
  vi.clearAllMocks();
  window.sessionStorage.clear();
  vi.spyOn(Capacitor, "getPlatform").mockReturnValue("web");
  validateUrl.mockReturnValue({
    valid: false,
    reason: "Enter a supported URL.",
  });
  clipboardReadText.mockRejectedValue(
    new Error("Automatic clipboard reading is unavailable here."),
  );
});

describe("UrlBar clipboard fallback", () => {
  it("shows the supported media sites below the paste and analyze controls", () => {
    render(
      <UrlBar
        url=""
        onUrlChange={vi.fn()}
        onAnalyze={vi.fn()}
        onClear={vi.fn()}
        analyzing={false}
      />,
    );

    const supportedSites = screen.getByRole("group", {
      name: "Supported media sites",
    });
    expect(supportedSites).toHaveTextContent(
      /YouTube.*Vimeo.*SoundCloud.*Twitch.*Bandcamp.*Facebook.*Instagram.*Pinterest.*TikTok.*X.*Reddit.*Dailymotion/,
    );
    expect(
      screen.getByText("Analyze links from").compareDocumentPosition(
        screen.getByRole("button", { name: "Analyze" }),
      ) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
  });

  it("does not automatically analyze the same clipboard link after remounting", async () => {
    const url = "https://www.facebook.com/reel/12345/";
    const firstAnalyze = vi.fn();
    clipboardReadSupportedUrl.mockResolvedValue(url);
    validateUrl.mockReturnValue({ valid: true, platform: "facebook" });

    const first = render(
      <UrlBar
        url=""
        onUrlChange={vi.fn()}
        onAnalyze={firstAnalyze}
        onClear={vi.fn()}
        analyzing={false}
      />,
    );
    await waitFor(() => expect(firstAnalyze).toHaveBeenCalledWith(url));
    first.unmount();

    const secondAnalyze = vi.fn();
    render(
      <UrlBar
        url=""
        onUrlChange={vi.fn()}
        onAnalyze={secondAnalyze}
        onClear={vi.fn()}
        analyzing={false}
      />,
    );

    await waitFor(() =>
      expect(clipboardReadSupportedUrl).toHaveBeenCalledTimes(2),
    );
    expect(secondAnalyze).not.toHaveBeenCalled();
  });

  it("does not auto-detect the clipboard during or after a shared URL flow", () => {
    const view = render(
      <UrlBar
        url="https://www.tiktok.com/@creator/video/123"
        onUrlChange={vi.fn()}
        onAnalyze={vi.fn()}
        onClear={vi.fn()}
        analyzing={false}
        hasSharedUrl
      />,
    );

    view.rerender(
      <UrlBar
        url=""
        onUrlChange={vi.fn()}
        onAnalyze={vi.fn()}
        onClear={vi.fn()}
        analyzing={false}
      />,
    );
    fireEvent.focus(window);

    expect(clipboardReadSupportedUrl).not.toHaveBeenCalled();
  });

  it("never automatically reads the clipboard on Android, even before a share intent arrives", () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    clipboardReadSupportedUrl.mockResolvedValue(
      "https://www.tiktok.com/@old/video/111",
    );
    validateUrl.mockReturnValue({ valid: true, platform: "tiktok" });
    const onAnalyze = vi.fn();

    render(
      <UrlBar
        url=""
        onUrlChange={vi.fn()}
        onAnalyze={onAnalyze}
        onClear={vi.fn()}
        analyzing={false}
      />,
    );
    fireEvent.focus(window);
    document.dispatchEvent(new Event("visibilitychange"));

    expect(clipboardReadSupportedUrl).not.toHaveBeenCalled();
    expect(onAnalyze).not.toHaveBeenCalled();
  });

  it("still lets Android users paste manually", async () => {
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    const url = "https://www.tiktok.com/@creator/video/123";
    clipboardReadText.mockResolvedValue(url);
    validateUrl.mockReturnValue({ valid: true, platform: "tiktok" });
    const onAnalyze = vi.fn();

    render(
      <UrlBar
        url=""
        onUrlChange={vi.fn()}
        onAnalyze={onAnalyze}
        onClear={vi.fn()}
        analyzing={false}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Paste" }));

    await waitFor(() => expect(onAnalyze).toHaveBeenCalledWith(url));
    expect(clipboardReadText).toHaveBeenCalledOnce();
    expect(clipboardReadSupportedUrl).not.toHaveBeenCalled();
  });

  it("focuses the link field and explains how to paste manually", async () => {
    render(
      <UrlBar
        url=""
        onUrlChange={vi.fn()}
        onAnalyze={vi.fn()}
        onClear={vi.fn()}
        analyzing={false}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Paste" }));

    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "Media link" })).toHaveFocus();
    });
    expect(toastInfo).toHaveBeenCalledWith(
      "Automatic clipboard reading is unavailable here.",
      {
        description: "Use your device’s Paste command in the focused link field.",
      },
    );
  });

  it("pastes and analyzes a supported link from the clipboard", async () => {
    const url = "https://www.instagram.com/reel/abc123/";
    const onUrlChange = vi.fn();
    const onAnalyze = vi.fn();
    clipboardReadText.mockResolvedValue(`A reel: ${url}`);
    validateUrl.mockReturnValue({ valid: true, platform: "instagram" });

    render(
      <UrlBar
        url=""
        onUrlChange={onUrlChange}
        onAnalyze={onAnalyze}
        onClear={vi.fn()}
        analyzing={false}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Paste" }));

    await waitFor(() => {
      expect(onUrlChange).toHaveBeenCalledWith(url);
      expect(onAnalyze).toHaveBeenCalledWith(url);
    });
  });
});
