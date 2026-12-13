import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ACTIVE_STATUSES,
  DownloadsContext,
  type AppNotification,
  type DownloadsContextValue,
} from "@/hooks/use-downloads.ts";
import { errorMessage } from "@/services/errors.ts";
import { getServices, type DownloadJob } from "@/services/index.ts";
import {
  BACKEND_UNAVAILABLE_MESSAGE,
  isBackendUnavailableError,
  onlineServiceErrorMessage,
} from "@/services/backend-availability.ts";
import { useNetworkStatus } from "@/components/providers/network-status-context.ts";
import { historyEntryFromJob } from "@/services/history-storage.ts";
import { getGuestToken } from "@/lib/guest.ts";
import { requestDownloadNotificationPermission } from "@/services/native-storage.ts";
import {
  BROWSER_DOWNLOADS_MODE,
  NATIVE_DOCUMENTS_MODE,
  requestNativeDownloadAccess,
} from "@/services/device-storage.ts";

type StatusStream = {
  start: () => void;
  stop: () => void;
};

const RECENT_COMPLETION_WINDOW_MS = 2 * 60 * 1000;
const DEVICE_SAVE_RETRY_DELAYS_MS = [30_000, 60_000] as const;
const ACCEPTED_JOB_RECOVERY_WINDOW_MS = 5_000;

type FailedDeviceSave = {
  attempt: number;
  retryAt: number;
};

function createPollingStatusStream(
  refresh: () => Promise<void>,
  getIntervalMs: () => number,
): StatusStream {
  let timeoutId: number | undefined;
  let stopped = true;
  let inFlight = false;

  const schedule = () => {
    if (stopped || document.visibilityState !== "visible") return;
    timeoutId = window.setTimeout(() => void poll(), getIntervalMs());
  };

  const poll = async () => {
    if (stopped || inFlight || document.visibilityState !== "visible") return;
    inFlight = true;
    try {
      await refresh();
    } finally {
      inFlight = false;
      schedule();
    }
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") {
      if (timeoutId !== undefined) {
        window.clearTimeout(timeoutId);
        timeoutId = undefined;
      }
      void poll();
    } else if (timeoutId !== undefined) {
      window.clearTimeout(timeoutId);
      timeoutId = undefined;
    }
  };

  return {
    start() {
      if (!stopped) return;
      stopped = false;
      document.addEventListener("visibilitychange", onVisibilityChange);
      void poll();
    },
    stop() {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (timeoutId !== undefined) window.clearTimeout(timeoutId);
      timeoutId = undefined;
    },
  };
}

function downloadJobsAreEqual(previous: DownloadJob[], next: DownloadJob[]) {
  return (
    previous.length === next.length &&
    previous.every((job, index) => {
      const nextJob = next[index];
      return (
        job.id === nextJob.id &&
        job.kind === nextJob.kind &&
        job.extension === nextJob.extension &&
        job.qualityLabel === nextJob.qualityLabel &&
        job.priority === nextJob.priority &&
        job.status === nextJob.status &&
        job.progress === nextJob.progress &&
        job.downloadedBytes === nextJob.downloadedBytes &&
        job.totalBytes === nextJob.totalBytes &&
        job.speedBps === nextJob.speedBps &&
        job.etaSec === nextJob.etaSec &&
        job.error === nextJob.error &&
        job.createdAt === nextJob.createdAt &&
        job.completedAt === nextJob.completedAt &&
        job.filePath === nextJob.filePath &&
        JSON.stringify(job.request) === JSON.stringify(nextJob.request)
      );
    })
  );
}

function matchesAcceptedDownload(
  job: DownloadJob,
  request: DownloadJob["request"],
  startedAt: number,
) {
  const createdAt = Date.parse(job.createdAt);
  return (
    Number.isFinite(createdAt) &&
    createdAt >= startedAt - ACCEPTED_JOB_RECOVERY_WINDOW_MS &&
    job.request.sourceUrl === request.sourceUrl &&
    JSON.stringify(job.request.selection) === JSON.stringify(request.selection)
  );
}

/**
 * Holds the live download queue and refreshes it from the backend.
 */
export default function DownloadsProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const queryClient = useQueryClient();
  const { backendReachable, isOnline, reportBackendReachable } =
    useNetworkStatus();
  const [jobs, setJobs] = useState<DownloadJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<AppNotification[]>([]);
  const lastStatus = useRef(new Map<string, DownloadJob["status"]>());
  const hasActiveJobs = useRef(false);
  const savingJobs = useRef(new Set<string>());
  const attemptedJobs = useRef(new Set<string>());
  const failedDeviceSaves = useRef(new Map<string, FailedDeviceSave>());
  const savingLegacyItems = useRef(false);
  const attemptedLegacyItems = useRef(new Set<string>());
  const hasReachedBackend = useRef(false);
  const backendOutageNotified = useRef(false);
  const previousBackendReachable = useRef<boolean | null>(null);
  const previousNetworkOnline = useRef(isOnline);

  const notify = useCallback(
    (n: Omit<AppNotification, "id" | "createdAt" | "read">) => {
      setNotifications((prev) =>
        [
          {
            ...n,
            id: `n_${Date.now()}_${prev.length}`,
            createdAt: new Date().toISOString(),
            read: false,
          },
          ...prev,
        ].slice(0, 30),
      );
    },
    [],
  );

  useEffect(() => {
    if (backendReachable === true) {
      if (backendOutageNotified.current) {
        notify({
          kind: "completed",
          title: "Backend is back online",
          body: "The backend is responding again. Any service update is complete.",
        });
      }
      hasReachedBackend.current = true;
      backendOutageNotified.current = false;
    } else if (
      backendReachable === false &&
      isOnline &&
      previousNetworkOnline.current &&
      previousBackendReachable.current === true &&
      hasReachedBackend.current &&
      !backendOutageNotified.current
    ) {
      notify({
        kind: "info",
        title: "Backend temporarily unavailable",
        body: "MediaDock cannot reach its backend. A service update may be underway; we will notify you when it is back.",
      });
      backendOutageNotified.current = true;
    }

    previousBackendReachable.current = backendReachable;
    previousNetworkOnline.current = isOnline;
  }, [backendReachable, isOnline, notify]);

  const saveCompletedFile = useCallback(
    async (
      jobId: string,
      filename: string,
      filePath: string,
      destination?: string,
    ) => {
      if (savingJobs.current.has(jobId) || attemptedJobs.current.has(jobId))
        return;
      savingJobs.current.add(jobId);
      attemptedJobs.current.add(jobId);
      try {
        await getServices().fileSystem.saveCompletedFile(
          jobId,
          filename,
          filePath,
          destination,
        );
        failedDeviceSaves.current.delete(jobId);
        void queryClient.invalidateQueries({ queryKey: ["astrid", "history"] });
        void queryClient.invalidateQueries({ queryKey: ["astrid", "library"] });
        void queryClient.invalidateQueries({
          queryKey: ["astrid", "overview"],
        });
        const downloadMode = await getServices().fileSystem.getFolderName();
        if (downloadMode === BROWSER_DOWNLOADS_MODE) {
          toast.success("Sent to browser downloads", { description: filename });
        } else if (downloadMode === NATIVE_DOCUMENTS_MODE) {
          toast.success(
            Capacitor.getPlatform() === "android"
              ? "Saved to Downloads/MediaDock"
              : "Saved to MediaDock Documents",
            { description: filename },
          );
        } else {
          toast.success("Saved to your device", { description: filename });
        }
      } catch (error) {
        const attempt =
          (failedDeviceSaves.current.get(jobId)?.attempt ?? 0) + 1;
        const retryDelay = DEVICE_SAVE_RETRY_DELAYS_MS[attempt - 1];
        if (retryDelay !== undefined) {
          attemptedJobs.current.delete(jobId);
          failedDeviceSaves.current.set(jobId, {
            attempt,
            retryAt: Date.now() + retryDelay,
          });
        } else {
          failedDeviceSaves.current.delete(jobId);
        }
        toast.error(
          errorMessage(
            error,
            "Could not save the completed media to your device.",
          ),
        );
      } finally {
        savingJobs.current.delete(jobId);
      }
    },
    [queryClient],
  );

  const migrateLegacyLibraryItems = useCallback(async () => {
    const services = getServices();
    if (!services.fileSystem || !services.library || savingLegacyItems.current)
      return;

    savingLegacyItems.current = true;
    try {
      const folderName = await services.fileSystem.getFolderName();
      if (
        !folderName ||
        folderName === BROWSER_DOWNLOADS_MODE ||
        folderName === NATIVE_DOCUMENTS_MODE
      )
        return;
      const items = await services.library.list();
      for (const item of items) {
        if (!item.filePath || !item.id.startsWith("lib_")) continue;
        if (attemptedLegacyItems.current.has(item.id)) continue;
        attemptedLegacyItems.current.add(item.id);
        try {
          await saveCompletedFile(
            item.id.slice(4),
            item.filename.replace(/\\/g, "/").split("/").pop() ?? item.filename,
            item.filePath,
          );
        } catch (error) {
          toast.error(
            errorMessage(
              error,
              `Could not move ${item.filename} to your device.`,
            ),
          );
        }
      }
    } finally {
      savingLegacyItems.current = false;
    }
  }, [saveCompletedFile]);

  const syncJobs = useCallback(async () => {
    try {
      const { downloads } = getServices();
      const nextJobs = await downloads.list();
      const nextStatus = new Map<string, DownloadJob["status"]>();

      for (const job of nextJobs) {
        const previous = lastStatus.current.get(job.id);
        const newlyCompleted =
          previous !== undefined && ACTIVE_STATUSES.has(previous);
        const recentlyCompleted =
          previous === undefined &&
          job.completedAt !== undefined &&
          Date.now() - new Date(job.completedAt).getTime() >= 0 &&
          Date.now() - new Date(job.completedAt).getTime() <=
            RECENT_COMPLETION_WINDOW_MS;
        const failedSave = failedDeviceSaves.current.get(job.id);
        const saveRetryIsDue =
          failedSave !== undefined && Date.now() >= failedSave.retryAt;
        if (job.status === "completed" && job.filePath) {
          const filename = job.filePath.replace(/\\/g, "/").split("/").pop();
          if (
            filename &&
            (newlyCompleted || recentlyCompleted || saveRetryIsDue)
          ) {
            const requestedDestination = job.request.destination;
            const deviceDestination =
              requestedDestination === "." ||
              requestedDestination.startsWith("./")
                ? requestedDestination
                : undefined;
            void saveCompletedFile(
              job.id,
              filename,
              job.filePath,
              deviceDestination,
            );
          }
        }
        nextStatus.set(job.id, job.status);

        if (previous !== job.status) {
          const historyEntry = historyEntryFromJob(job);
          if (historyEntry) {
            try {
              await getServices().history.remember(historyEntry);
            } catch (error) {
              toast.error(
                errorMessage(
                  error,
                  "Could not save download details on this device.",
                ),
              );
            }
          }
        }

        if (previous !== job.status && previous !== undefined) {
          if (["completed", "failed", "cancelled"].includes(job.status)) {
            void queryClient.invalidateQueries({
              queryKey: ["astrid", "history"],
            });
            void queryClient.invalidateQueries({
              queryKey: ["astrid", "library"],
            });
            void queryClient.invalidateQueries({
              queryKey: ["astrid", "overview"],
            });
          }
          if (job.status === "completed") {
            notify({
              kind: "completed",
              title: "Download complete",
              body: `${job.request.title} is ready.`,
            });
            toast.success("Download complete", {
              description: job.request.title,
            });
          } else if (job.status === "failed") {
            notify({
              kind: "failed",
              title: "Download failed",
              body: `${job.request.title}: ${job.error ?? "Unknown error"}`,
            });
            toast.error("Download failed", { description: job.request.title });
          }
        }
      }

      lastStatus.current = nextStatus;
      hasActiveJobs.current = nextJobs.some((job) =>
        ACTIVE_STATUSES.has(job.status),
      );
      setJobs((current) =>
        downloadJobsAreEqual(current, nextJobs) ? current : nextJobs,
      );
      setError(null);
      setLoading(false);
      void migrateLegacyLibraryItems();
    } catch (error) {
      setLoading(false);
      setError(errorMessage(error, "Could not refresh the download queue."));
    }
  }, [migrateLegacyLibraryItems, notify, queryClient, saveCompletedFile]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    const onFolderChanged = () => {
      attemptedJobs.current.clear();
      failedDeviceSaves.current.clear();
      attemptedLegacyItems.current.clear();
      void syncJobs();
    };
    const statusStream = createPollingStatusStream(syncJobs, () =>
      hasActiveJobs.current ? 2500 : 15000,
    );

    window.addEventListener("astrid:device-folder-changed", onFolderChanged);
    statusStream.start();
    return () => {
      window.removeEventListener(
        "astrid:device-folder-changed",
        onFolderChanged,
      );
      statusStream.stop();
    };
  }, [syncJobs]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const guestToken = getGuestToken();
    if (!guestToken) return;
    const clearGuestSession = () => {
      void fetch("/api/v1/guest-session", {
        method: "DELETE",
        headers: { "X-Guest-Token": guestToken },
        keepalive: true,
      }).catch((error: unknown) => {
        console.error("Could not clear the temporary guest session.", error);
      });
    };
    window.addEventListener("pagehide", clearGuestSession);
    return () => window.removeEventListener("pagehide", clearGuestSession);
  }, []);

  const run = useCallback(
    async (action: () => Promise<unknown>, fallback: string) => {
      try {
        await action();
        await syncJobs();
      } catch (error) {
        toast.error(errorMessage(error, fallback));
      }
    },
    [syncJobs],
  );

  const value = useMemo<DownloadsContextValue>(() => {
    const { downloads } = getServices();
    const active = jobs.filter((j) => ACTIVE_STATUSES.has(j.status));
    const sized = active.filter((j) => j.totalBytes);
    const total = sized.reduce((s, j) => s + (j.totalBytes ?? 0), 0);
    const done = sized.reduce((s, j) => s + j.downloadedBytes, 0);
    return {
      jobs,
      loading,
      error,
      refresh: syncJobs,
      activeCount: active.length,
      aggregateProgress: total ? done / total : 0,
      aggregateSpeedBps: active.reduce((s, j) => s + (j.speedBps ?? 0), 0),
      start: async (request) => {
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          toast.info("No internet connection", {
            description: "Connect to the internet before starting a download.",
          });
          return null;
        }
        const startedAt = Date.now();
        try {
          const services = getServices();
          const reachable = await services.connectivity.checkBackend();
          reportBackendReachable(reachable);
          if (!reachable) {
            toast.error("Server unavailable", {
              description: BACKEND_UNAVAILABLE_MESSAGE,
            });
            return null;
          }

          let folderName = await services.fileSystem.getFolderName();
          if (!folderName) {
            folderName = await services.fileSystem.chooseFolder();
          }
          if (!folderName) {
            toast.info("Download not queued", {
              description:
                "Choose a download folder in Settings before starting.",
            });
            return null;
          }
          if (folderName === NATIVE_DOCUMENTS_MODE) {
            await requestNativeDownloadAccess();
          }
          if (
            Capacitor.getPlatform() === "android" &&
            folderName === NATIVE_DOCUMENTS_MODE
          ) {
            try {
              const { granted } = await requestDownloadNotificationPermission();
              if (!granted) {
                toast.info("System notifications are disabled", {
                  description:
                    "The download will still be saved to your device.",
                });
              }
            } catch (permissionError) {
              console.error(
                "Could not request Android download notifications.",
                permissionError,
              );
              toast.info("Download notifications are unavailable", {
                description: "The download will still be saved to your device.",
              });
            }
          }
          const job = await downloads.start(request);
          notify({
            kind: "info",
            title: "Added to queue",
            body: request.title,
          });
          await syncJobs();
          return job;
        } catch (error) {
          if (isBackendUnavailableError(error)) {
            const services = getServices();
            const reachable = await services.connectivity.checkBackend();
            reportBackendReachable(reachable);
            if (reachable) {
              try {
                const acceptedJob = (await services.downloads.list()).find(
                  (job) =>
                    matchesAcceptedDownload(job, request, startedAt),
                );
                if (acceptedJob) {
                  await syncJobs();
                  return acceptedJob;
                }
              } catch {
                // Keep the original download error when queue recovery fails.
              }
              toast.error(errorMessage(error, "Could not start the download."));
              return null;
            }
          }
          toast.error(
            onlineServiceErrorMessage(error, "Could not start the download."),
          );
          return null;
        }
      },
      pause: (id) =>
        run(() => downloads.pause(id), "Could not pause the download."),
      resume: (id) =>
        run(() => downloads.resume(id), "Could not resume the download."),
      cancel: (id) =>
        run(() => downloads.cancel(id), "Could not cancel the download."),
      retry: (id) =>
        run(() => downloads.retry(id), "Could not retry the download."),
      remove: (id) =>
        run(() => downloads.remove(id), "Could not remove the download."),
      notifications,
      unreadCount: notifications.filter((n) => !n.read).length,
      markAllRead: () =>
        setNotifications((prev) => prev.map((n) => ({ ...n, read: true }))),
      dismissNotification: (id) =>
        setNotifications((prev) => prev.filter((n) => n.id !== id)),
      clearNotifications: () => setNotifications([]),
    };
  }, [
    error,
    jobs,
    loading,
    notifications,
    notify,
    reportBackendReachable,
    run,
    syncJobs,
  ]);

  return <DownloadsContext value={value}>{children}</DownloadsContext>;
}
