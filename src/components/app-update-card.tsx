import { useCallback, useEffect, useState } from "react";
import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { Download, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button.tsx";
import { Panel } from "@/components/layout.tsx";
import {
  checkForAppUpdate,
  type AppUpdateManifest,
} from "@/services/app-updates.ts";
import {
  downloadToDownloads,
  installDownloadedApk,
  requestDownloadNotificationPermission,
} from "@/services/native-storage.ts";
import { errorMessage } from "@/services/errors.ts";
import { toast } from "sonner";

type UpdateState =
  | { kind: "checking" }
  | { kind: "current"; version: string; source: "website" | "github" }
  | {
      kind: "available";
      version: string;
      manifest: AppUpdateManifest;
      permissionRequired?: boolean;
    }
  | { kind: "error"; message: string };

export function AppUpdateCard() {
  const [state, setState] = useState<UpdateState>({ kind: "checking" });
  const [installedPath, setInstalledPath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const checkForUpdates = useCallback(async () => {
    try {
      const appInfo = await App.getInfo();
      setState({ kind: "checking" });
      setInstalledPath(null);
      const installedVersionCode = Number(appInfo.build);
      if (
        !Number.isSafeInteger(installedVersionCode) ||
        installedVersionCode < 1
      ) {
        throw new Error("Could not read the installed Android version code.");
      }

      const result = await checkForAppUpdate(installedVersionCode);
      if (result.hasUpdate) {
        setState({
          kind: "available",
          version: appInfo.version,
          manifest: result.manifest,
        });
      } else {
        setState({
          kind: "current",
          version: appInfo.version,
          source: result.manifest.source,
        });
      }
    } catch (error) {
      setState({
        kind: "error",
        message: errorMessage(error, "Could not check for app updates."),
      });
    }
  }, []);

  useEffect(() => {
    if (Capacitor.getPlatform() !== "android") return;
    const timer = window.setTimeout(() => void checkForUpdates(), 0);
    return () => window.clearTimeout(timer);
  }, [checkForUpdates]);

  const downloadUpdate = async (manifest: AppUpdateManifest) => {
    const filename = `MediaDock-${manifest.versionCode}.apk`;
    const relativePath = `Updates/${filename}`;
    setBusy(true);
    try {
      try {
        const { granted } = await requestDownloadNotificationPermission();
        if (!granted) {
          toast.info("Update is downloading without a system notification", {
            description:
              "Allow MediaDock notifications in Android settings to see download progress.",
          });
        }
      } catch (error) {
        toast.error(
          errorMessage(
            error,
            "Could not request update notification permission.",
          ),
        );
      }

      await downloadToDownloads({
        url: manifest.downloadUrl,
        filename,
        relativeDirectory: "Updates",
        appUpdate: true,
      });
      setInstalledPath(relativePath);
      await startInstaller(relativePath);
    } catch (error) {
      setState({
        kind: "error",
        message: errorMessage(error, "Could not download the app update."),
      });
    } finally {
      setBusy(false);
    }
  };

  const startInstaller = async (relativePath: string) => {
    const result = await installDownloadedApk({ relativePath });
    if (!result.started) {
      setState((current) =>
        current.kind === "available"
          ? { ...current, permissionRequired: true }
          : current,
      );
    }
  };

  const installAvailableUpdate = async () => {
    if (!installedPath) return;
    setBusy(true);
    try {
      await startInstaller(installedPath);
    } catch (error) {
      setState({
        kind: "error",
        message: errorMessage(error, "Could not start the Android installer."),
      });
    } finally {
      setBusy(false);
    }
  };

  if (Capacitor.getPlatform() !== "android") return null;

  return (
    <Panel className="p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h3 className="text-lg font-semibold">App updates</h3>
          <p
            role="status"
            aria-live="polite"
            className="mt-1 text-sm text-muted-foreground"
          >
            {state.kind === "checking"
              ? "Checking for the latest MediaDock version…"
              : state.kind === "current"
                ? `MediaDock ${state.version} is up to date (checked via ${state.source === "github" ? "GitHub Releases" : "the website"}).`
                : state.kind === "available"
                  ? `MediaDock ${state.manifest.versionName} is available (installed: ${state.version}) — found via ${state.manifest.source === "github" ? "GitHub Releases" : "the website"}.`
                  : state.message}
          </p>
          {state.kind === "available" && state.manifest.releaseNotes && (
            <p className="mt-2 whitespace-pre-wrap text-sm">
              {state.manifest.releaseNotes}
            </p>
          )}
          {state.kind === "available" && state.permissionRequired && (
            <p className="mt-2 text-sm text-muted-foreground">
              Allow MediaDock to install unknown apps in Android settings, then
              tap Install update again.
            </p>
          )}
        </div>
        <div className="flex shrink-0 gap-2">
          {state.kind === "available" && (
            <Button
              type="button"
              disabled={busy}
              onClick={() =>
                installedPath
                  ? void installAvailableUpdate()
                  : void downloadUpdate(state.manifest)
              }
            >
              <Download className="mr-2 size-4" />
              {busy
                ? "Preparing update…"
                : installedPath
                  ? "Install update"
                  : "Download update"}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            disabled={busy || state.kind === "checking"}
            onClick={() => void checkForUpdates()}
          >
            <RefreshCw
              className={`mr-2 size-4 ${state.kind === "checking" ? "animate-spin" : ""}`}
            />
            {state.kind === "checking" ? "Checking…" : "Check for updates"}
          </Button>
        </div>
      </div>
    </Panel>
  );
}
