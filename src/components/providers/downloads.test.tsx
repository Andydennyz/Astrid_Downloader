import { useContext } from "react";
import { act, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DownloadJob } from "@/services/types.ts";
import { ServiceError } from "@/services/errors.ts";

const {
  list,
  start,
  checkBackend,
  getFolderName,
  saveCompletedFile,
} = vi.hoisted(() => ({
  list: vi.fn(),
  start: vi.fn(),
  checkBackend: vi.fn(),
  getFolderName: vi.fn(),
  saveCompletedFile: vi.fn(),
}));

vi.mock("@/services/index.ts", () => ({
  getServices: () => ({
    downloads: { list, start },
    connectivity: { checkBackend },
    fileSystem: {
      getFolderName,
      saveCompletedFile,
    },
    library: { list: vi.fn().mockResolvedValue([]) },
  }),
}));

import {
  DownloadsContext,
  type DownloadsContextValue,
} from "@/hooks/use-downloads.ts";
import { NetworkStatusContext } from "@/components/providers/network-status-context.ts";
import DownloadsProvider from "./downloads.tsx";

const originalVisibilityState = Object.getOwnPropertyDescriptor(
  document,
  "visibilityState",
);

function createJob(status: DownloadJob["status"], progress = 0): DownloadJob {
  return {
    id: "job-1",
    request: {
      sourceUrl: "https://example.com/video",
      title: "Test video",
      creator: "Test creator",
      thumbnailUrl: "",
      durationSec: 30,
      selection: {
        mode: "video+audio",
        videoQuality: "best",
        audioFormat: "best",
        container: "mp4",
      },
      destination: "",
    },
    kind: "video",
    extension: "mp4",
    qualityLabel: "best",
    status,
    progress,
    downloadedBytes: 0,
    totalBytes: 100,
    speedBps: 0,
    etaSec: 0,
    createdAt: "2026-01-01T00:00:00Z",
  };
}

function renderDownloadsProbe(
  snapshots: Array<{ progress: number; loading: boolean }>,
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  function Probe() {
    const value = useContext(DownloadsContext);
    if (!value) throw new Error("Downloads context is missing.");
    snapshots.push({
      progress: value.jobs[0]?.progress ?? -1,
      loading: value.loading,
    });
    return null;
  }

  return render(
    <QueryClientProvider client={queryClient}>
      <DownloadsProvider>
        <Probe />
      </DownloadsProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  list.mockResolvedValue([]);
  start.mockResolvedValue(createJob("queued"));
  checkBackend.mockResolvedValue(true);
  getFolderName.mockResolvedValue("browser-downloads");
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: "visible",
  });
});

afterEach(() => {
  vi.useRealTimers();
  if (originalVisibilityState) {
    Object.defineProperty(document, "visibilityState", originalVisibilityState);
  } else {
    Reflect.deleteProperty(document, "visibilityState");
  }
});

describe("DownloadsProvider polling", () => {
  it("recovers an accepted download when the response fails", async () => {
    const acceptedJob = {
      ...createJob("queued"),
      createdAt: new Date().toISOString(),
    };
    start.mockRejectedValueOnce(
      new ServiceError("UNAVAILABLE", "Download endpoint failed."),
    );
    list.mockResolvedValue([acceptedJob]);
    let context: DownloadsContextValue | null = null;

    function Probe() {
      context = useContext(DownloadsContext);
      return null;
    }

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    render(
      <QueryClientProvider client={queryClient}>
        <DownloadsProvider>
          <Probe />
        </DownloadsProvider>
      </QueryClientProvider>,
    );
    await act(async () => {
      await Promise.resolve();
    });

    let result: DownloadJob | null = null;
    await act(async () => {
      result = await context?.start(acceptedJob.request) ?? null;
    });

    expect(result).toEqual(acceptedJob);
    expect(checkBackend).toHaveBeenCalledTimes(2);
    expect(start).toHaveBeenCalledOnce();
  });

  it("notifies when the backend becomes unavailable and recovers", async () => {
    list.mockResolvedValue([]);
    const reportBackendReachable = vi.fn();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    function Probe() {
      const value = useContext(DownloadsContext);
      if (!value) throw new Error("Downloads context is missing.");
      return (
        <div>
          {value.notifications.map((notification) => (
            <p key={notification.id}>{notification.title}</p>
          ))}
        </div>
      );
    }

    const renderWithBackend = (backendReachable: boolean) => (
      <NetworkStatusContext
        value={{
          isOnline: true,
          backendReachable,
          reportBackendReachable,
        }}
      >
        <QueryClientProvider client={queryClient}>
          <DownloadsProvider>
            <Probe />
          </DownloadsProvider>
        </QueryClientProvider>
      </NetworkStatusContext>
    );

    const view = render(renderWithBackend(true));
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      screen.queryByText("Backend temporarily unavailable"),
    ).not.toBeInTheDocument();

    view.rerender(renderWithBackend(false));
    expect(screen.getByText("Backend temporarily unavailable")).toBeVisible();

    view.rerender(renderWithBackend(true));
    expect(screen.getByText("Backend is back online")).toBeVisible();
  });

  it("keeps live progress frequent and applies changed job data", async () => {
    list
      .mockResolvedValueOnce([createJob("downloading", 0.1)])
      .mockResolvedValueOnce([createJob("downloading", 0.2)]);
    const snapshots: Array<{ progress: number; loading: boolean }> = [];
    renderDownloadsProbe(snapshots);

    await act(async () => {
      await Promise.resolve();
    });
    expect(list).toHaveBeenCalledTimes(1);
    expect(snapshots.at(-1)).toEqual({ progress: 0.1, loading: false });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2499);
    });
    expect(list).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(list).toHaveBeenCalledTimes(2);
    expect(snapshots.at(-1)).toEqual({ progress: 0.2, loading: false });
  });

  it("backs off while idle and avoids rerendering consumers for unchanged jobs", async () => {
    list.mockResolvedValue([createJob("completed")]);
    const snapshots: Array<{ progress: number; loading: boolean }> = [];
    renderDownloadsProbe(snapshots);

    await act(async () => {
      await Promise.resolve();
    });
    const renderCount = snapshots.length;
    expect(list).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(14_999);
    });
    expect(list).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(list).toHaveBeenCalledTimes(2);
    expect(snapshots).toHaveLength(renderCount);
  });

  it("does not re-save old completed backend jobs on initial sync", async () => {
    const completed = {
      ...createJob("completed"),
      filePath: "C:\\storage\\media-job-1.mp4",
    };
    list.mockResolvedValue([completed]);
    renderDownloadsProbe([]);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(saveCompletedFile).not.toHaveBeenCalled();
  });

  it("automatically transfers jobs that complete during the current session", async () => {
    const queued = createJob("queued");
    const completed = {
      ...createJob("completed"),
      filePath: "C:\\storage\\media-job-1.mp4",
    };
    list.mockResolvedValueOnce([queued]).mockResolvedValue([completed]);
    saveCompletedFile.mockResolvedValue("media-job-1.mp4");
    renderDownloadsProbe([]);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });

    expect(saveCompletedFile).toHaveBeenCalledWith(
      "job-1",
      "media-job-1.mp4",
      "C:\\storage\\media-job-1.mp4",
      undefined,
    );
  });

  it("retries a failed device save after a delay", async () => {
    const queued = createJob("queued");
    const completed = {
      ...createJob("completed"),
      filePath: "C:\\storage\\media-job-1.mp4",
    };
    list.mockResolvedValueOnce([queued]).mockResolvedValue([completed]);
    saveCompletedFile
      .mockRejectedValueOnce(new Error("Temporary transfer failure"))
      .mockResolvedValue("media-job-1.mp4");
    renderDownloadsProbe([]);

    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2500);
    });
    expect(saveCompletedFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(29_999);
    });
    expect(saveCompletedFile).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(saveCompletedFile).toHaveBeenCalledTimes(2);
  });
});
