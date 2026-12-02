import { useCallback, useEffect, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import {
  ArrowDownToLine,
  ArrowLeftRight,
  ArrowUpFromLine,
  Check,
  CheckCircle2,
  CircleAlert,
  Clock3,
  File,
  FolderOpen,
  LoaderCircle,
  Radio,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge.tsx";
import { Button } from "@/components/ui/button.tsx";
import { Input } from "@/components/ui/input.tsx";
import { PageContainer } from "@/components/layout.tsx";
import { formatBytes } from "@/lib/format.ts";
import {
  isNativeTransferAvailable,
  transferNative,
  type IncomingTransfer,
  type TransferDevice,
  type TransferEvent,
  type TransferHistoryEntry,
  type TransferState,
} from "@/features/transfer/native-transfer.ts";

export const Route = createFileRoute("/_app/transfer")({
  head: () => ({ meta: [{ title: "Transfer · MediaDock" }] }),
  component: TransferPage,
});

const EMPTY_STATE: TransferState = {
  devices: [],
  isDiscovering: false,
  isReceiving: false,
  pairingCode: null,
  pairCodeExpiresAt: 0,
  deviceId: "",
  deviceName: "",
  port: 0,
  localAddress: null,
  receiveFolderName: null,
  selectedFiles: [],
  history: [],
  incomingRequests: [],
};

type Progress = {
  transferredBytes: number;
  totalBytes: number;
  bytesPerSecond: number;
};

function TransferPage() {
  const [state, setState] = useState(EMPTY_STATE);
  const [ready, setReady] = useState(false);
  const [selectedDevice, setSelectedDevice] = useState<TransferDevice | null>(
    null,
  );
  const [pairingCode, setPairingCode] = useState("");
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(Date.now);
  const progressSamples = useRef(
    new Map<string, { bytes: number; time: number }>(),
  );

  const refresh = useCallback(async () => {
    try {
      const current = await transferNative.getState();
      setState(current);
      setReady(true);
    } catch (reason) {
      setError(errorMessage(reason, "Transfer status is unavailable."));
      setReady(true);
    }
  }, []);

  const applyEvent = useCallback((event: TransferEvent) => {
    if (event.type === "device-found") {
      setState((current) => ({
        ...current,
        devices: [
          ...current.devices.filter(
            (device) => device.deviceId !== event.device.deviceId,
          ),
          event.device,
        ].sort((a, b) => a.name.localeCompare(b.name)),
      }));
      return;
    }
    if (event.type === "device-lost") {
      setState((current) => ({
        ...current,
        devices: current.devices.filter(
          (device) => device.deviceId !== event.deviceId,
        ),
      }));
      return;
    }
    if (event.type === "incoming-request") {
      const request: IncomingTransfer = {
        transferId: event.transferId,
        senderName: event.senderName,
        files: event.files,
        totalBytes: event.totalBytes,
        expiresAt: event.expiresAt,
      };
      setState((current) => ({
        ...current,
        incomingRequests: [
          ...current.incomingRequests.filter(
            (item) => item.transferId !== request.transferId,
          ),
          request,
        ],
      }));
      return;
    }
    if (event.type === "transfer-update") {
      const entry: TransferHistoryEntry = {
        id: event.transferId,
        peerName: event.peerName,
        direction: event.direction,
        fileNames: event.fileNames,
        sizeBytes: event.totalBytes,
        status: event.status,
        updatedAt: Date.now(),
        ...(event.error ? { error: event.error } : {}),
      };
      setState((current) => ({
        ...current,
        history: [
          entry,
          ...current.history.filter((item) => item.id !== entry.id),
        ].slice(0, 100),
        incomingRequests:
          event.status === "completed" ||
          event.status === "failed" ||
          event.status === "cancelled" ||
          event.status === "declined"
            ? current.incomingRequests.filter(
                (item) => item.transferId !== event.transferId,
              )
            : current.incomingRequests,
      }));
      const now = Date.now();
      const previous = progressSamples.current.get(event.transferId);
      const bytesPerSecond =
        previous && now > previous.time
          ? Math.max(
              0,
              (event.transferredBytes - previous.bytes) /
                ((now - previous.time) / 1000),
            )
          : 0;
      progressSamples.current.set(event.transferId, {
        bytes: event.transferredBytes,
        time: now,
      });
      setProgress((current) => ({
        ...current,
        [event.transferId]: {
          transferredBytes: event.transferredBytes,
          totalBytes: event.totalBytes,
          bytesPerSecond,
        },
      }));
      if (event.status === "completed") {
        toast.success(
          event.direction === "sent"
            ? `Sent files to ${event.peerName}.`
            : `Received files from ${event.peerName}.`,
        );
      } else if (event.status === "failed") {
        toast.error(event.error ?? "The transfer failed.");
      }
      return;
    }
    if (event.type === "receiving") {
      setState((current) => ({ ...current, isReceiving: event.enabled }));
      return;
    }
    if (event.type === "error") {
      setError(event.message);
      return;
    }
    if (event.type === "file-received") {
      toast.success(`${event.name} was saved to your selected folder.`);
    }
  }, []);

  useEffect(() => {
    if (!isNativeTransferAvailable()) return;
    let disposed = false;
    let listener: { remove: () => Promise<void> } | undefined;
    void transferNative
      .addListener((event) => {
        if (!disposed) applyEvent(event);
      })
      .then((handle) => {
        if (disposed) void handle.remove();
        else listener = handle;
      })
      .catch((reason: unknown) =>
        setError(errorMessage(reason, "Transfer events are unavailable.")),
      );
    void transferNative
      .getState()
      .then((current) => {
        setState(current);
        setReady(true);
      })
      .catch((reason: unknown) => {
        setError(errorMessage(reason, "Transfer status is unavailable."));
        setReady(true);
      });
    void transferNative
      .startDiscovery()
      .then(setState)
      .catch((reason: unknown) =>
        setError(
          errorMessage(reason, "Nearby-device discovery could not start."),
        ),
      );
    return () => {
      disposed = true;
      if (listener) void listener.remove();
      void transferNative.stopDiscovery();
    };
  }, [applyEvent, refresh]);

  useEffect(() => {
    if (!state.isReceiving) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [state.isReceiving]);

  const run = async (action: () => Promise<void>) => {
    setError(null);
    setBusy(true);
    try {
      await action();
    } catch (reason) {
      const message = errorMessage(reason, "The transfer action failed.");
      setError(message);
      toast.error(message);
    } finally {
      setBusy(false);
    }
  };

  const pickFiles = () =>
    run(async () => {
      const result = await transferNative.pickFiles();
      if (result.cancelled) return;
      setState((current) => ({
        ...current,
        selectedFiles: [
          ...current.selectedFiles,
          ...result.files.filter(
            (file) =>
              !current.selectedFiles.some(
                (existing) => existing.id === file.id,
              ),
          ),
        ],
      }));
    });

  const chooseFolder = () =>
    run(async () => {
      const result = await transferNative.chooseReceiveFolder();
      if (result.cancelled) return;
      await refresh();
      toast.success(
        `Receive folder set to ${result.folderName ?? "selected folder"}.`,
      );
    });

  const setReceiving = (enabled: boolean) =>
    run(async () => {
      const notificationPermission = enabled
        ? await transferNative.requestNotificationPermission()
        : null;
      const next = await transferNative.setReceivingEnabled(enabled);
      setState(next);
      if (enabled && !notificationPermission?.granted) {
        toast(
          "Receiving is on, but Android notifications are disabled. Keep MediaDock open to review incoming requests.",
        );
      } else {
        toast.success(enabled ? "Receiving is on." : "Receiving is off.");
      }
    });

  const renewPairingCode = () =>
    run(async () => setState(await transferNative.renewPairingCode()));

  const sendFiles = () => {
    if (!selectedDevice) return;
    const target = selectedDevice;
    const code = pairingCode.replace(/\D/g, "").slice(0, 6);
    if (code.length !== 6) {
      setError(
        "Enter the six-digit pairing code shown on the receiving device.",
      );
      return;
    }
    if (state.selectedFiles.length === 0) {
      setError("Choose at least one file to send.");
      return;
    }
    void run(async () => {
      await transferNative.sendFiles({
        deviceId: target.deviceId,
        pairingCode: code,
        fileIds: state.selectedFiles.map((file) => file.id),
      });
      setSelectedDevice(null);
      setPairingCode("");
      toast(
        `Connecting to ${target.name}. The receiver will be prompted after the secure connection is established.`,
      );
    });
  };

  const handleIncoming = (request: IncomingTransfer, accept: boolean) =>
    run(async () => {
      if (accept) await transferNative.acceptTransfer(request.transferId);
      else await transferNative.rejectTransfer(request.transferId);
      setState((current) => ({
        ...current,
        incomingRequests: current.incomingRequests.filter(
          (item) => item.transferId !== request.transferId,
        ),
      }));
      if (!accept) toast("Transfer declined.");
    });

  const removeSelectedFile = (id: string) =>
    run(async () => {
      await transferNative.removeSelectedFile(id);
      await refresh();
    });

  const cancelTransfer = (id: string) =>
    run(async () => {
      await transferNative.cancelTransfer(id);
    });

  const clearHistory = () =>
    run(async () => {
      await transferNative.clearHistory();
      setState((current) => ({ ...current, history: [] }));
    });

  if (!isNativeTransferAvailable()) {
    return (
      <PageContainer className="mx-auto flex max-w-[1180px] flex-col gap-5">
        <TransferHeader />
        <div className="rounded-3xl border border-border/70 bg-card/60 p-6 text-sm text-muted-foreground">
          MediaDock Transfer is available in the Android app. Open this page on
          an Android device to send and receive files over your local network.
        </div>
      </PageContainer>
    );
  }

  return (
    <PageContainer className="mx-auto flex max-w-[1180px] flex-col gap-5">
      <TransferHeader />

      {error && (
        <div
          role="alert"
          className="flex items-start gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 px-4 py-3 text-sm"
        >
          <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
          <p className="flex-1">{error}</p>
          <Button
            variant="ghost"
            size="icon"
            className="size-7 shrink-0"
            aria-label="Dismiss error"
            onClick={() => setError(null)}
          >
            <X className="size-4" />
          </Button>
        </div>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <section className="flex flex-col gap-5">
          <div className="rounded-3xl border border-border/70 bg-card/70 p-5 shadow-sm md:p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="flex items-center gap-2 font-display text-xl font-semibold">
                  <ArrowUpFromLine className="size-5 text-primary" />
                  Send files
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Select files, then choose a nearby device.
                </p>
              </div>
              <Button
                variant="outline"
                size="icon"
                aria-label="Refresh nearby devices"
                disabled={busy}
                onClick={() =>
                  void run(async () =>
                    setState(await transferNative.refreshDiscovery()),
                  )
                }
              >
                <RefreshCw className="size-4" />
              </Button>
            </div>

            <Button
              variant="outline"
              className="mt-5 h-12 w-full justify-start gap-3 rounded-xl"
              disabled={busy}
              onClick={() => void pickFiles()}
            >
              <File className="size-4 text-primary" />
              Choose files from this device
            </Button>

            {state.selectedFiles.length > 0 && (
              <div className="mt-3 flex flex-col divide-y divide-border/60 rounded-xl border border-border/60">
                {state.selectedFiles.map((file) => (
                  <div
                    key={file.id}
                    className="flex min-w-0 items-center gap-3 px-3 py-2.5"
                  >
                    <File className="size-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">
                        {file.name}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {formatFileSize(file.sizeBytes)}
                      </p>
                    </div>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8 shrink-0"
                      aria-label={`Remove ${file.name}`}
                      onClick={() => void removeSelectedFile(file.id)}
                    >
                      <X className="size-4" />
                    </Button>
                  </div>
                ))}
              </div>
            )}

            <div className="mt-5 flex items-center justify-between gap-3">
              <h3 className="text-sm font-semibold">Nearby devices</h3>
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <Radio className="size-3.5" />
                {state.devices.length
                  ? `${state.devices.length} found`
                  : state.isDiscovering
                    ? "Scanning"
                    : "Not scanning"}
              </span>
            </div>
            {state.devices.length === 0 ? (
              <div className="mt-3 rounded-xl border border-dashed border-border/70 px-4 py-6 text-center">
                <Search className="mx-auto size-5 text-muted-foreground" />
                <p className="mt-2 text-sm font-medium">
                  No nearby devices yet
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  Both phones should have MediaDock open and be on the same
                  Wi-Fi or hotspot.
                </p>
              </div>
            ) : (
              <div className="mt-3 flex flex-col gap-2">
                {state.devices.map((device) => (
                  <div
                    key={device.deviceId}
                    className="flex items-center gap-3 rounded-xl border border-border/60 p-3"
                  >
                    <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                      <ArrowLeftRight className="size-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">
                        {device.name}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {device.address}
                      </p>
                    </div>
                    <Button
                      size="sm"
                      disabled={busy || state.selectedFiles.length === 0}
                      onClick={() => {
                        setSelectedDevice(device);
                        setPairingCode("");
                      }}
                    >
                      Send
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="flex flex-col gap-5">
          <div className="rounded-3xl border border-border/70 bg-card/70 p-5 shadow-sm md:p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="flex items-center gap-2 font-display text-xl font-semibold">
                  <ArrowDownToLine className="size-5 text-primary" />
                  Receive files
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Choose where files are saved and approve each incoming
                  request.
                </p>
              </div>
              <Badge variant={state.isReceiving ? "default" : "outline"}>
                {state.isReceiving ? "Receiving on" : "Off"}
              </Badge>
            </div>

            <div className="mt-5 flex flex-wrap gap-2">
              <Button
                variant={state.isReceiving ? "outline" : "default"}
                disabled={busy}
                onClick={() => void setReceiving(!state.isReceiving)}
              >
                <Radio className="mr-2 size-4" />
                {state.isReceiving ? "Stop receiving" : "Turn on receiving"}
              </Button>
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void chooseFolder()}
              >
                <FolderOpen className="mr-2 size-4" />
                {state.receiveFolderName ? "Change folder" : "Choose folder"}
              </Button>
            </div>

            <div className="mt-4 flex items-start gap-3 rounded-xl bg-muted/40 p-3">
              {state.receiveFolderName ? (
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-primary" />
              ) : (
                <FolderOpen className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              )}
              <div className="min-w-0">
                <p className="text-sm font-medium">
                  {state.receiveFolderName ?? "No destination selected"}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Files are written only after you approve a request and are
                  verified with SHA-256.
                </p>
              </div>
            </div>

            {state.isReceiving && (
              <div className="mt-4 rounded-xl border border-primary/25 bg-primary/5 p-4">
                <div className="flex items-center gap-2 text-sm font-medium">
                  <ShieldCheck className="size-4 text-primary" />
                  Share this pairing code with the sender
                </div>
                <p className="mt-2 font-mono text-3xl font-semibold tracking-[0.3em]">
                  {state.pairingCode ?? "------"}
                </p>
                <p className="mt-2 text-xs text-muted-foreground">
                  {state.pairCodeExpiresAt > now
                    ? `Expires in ${formatEta(Math.ceil((state.pairCodeExpiresAt - now) / 1000))}.`
                    : "Expired. Turn receiving off and on to generate a new code."}{" "}
                  The connection is encrypted and you must approve every
                  transfer.
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  className="mt-3"
                  disabled={busy}
                  onClick={() => void renewPairingCode()}
                >
                  <RefreshCw className="mr-2 size-3.5" />
                  Generate new code
                </Button>
              </div>
            )}
          </div>

          {state.incomingRequests.length > 0 && (
            <div className="rounded-3xl border border-primary/30 bg-card/70 p-5 shadow-sm md:p-6">
              <h2 className="font-display text-xl font-semibold">
                Incoming requests
              </h2>
              <div className="mt-4 flex flex-col gap-3">
                {state.incomingRequests.map((request) => (
                  <IncomingRequestCard
                    key={request.transferId}
                    request={request}
                    hasDestination={Boolean(state.receiveFolderName)}
                    busy={busy}
                    onAccept={() => void handleIncoming(request, true)}
                    onReject={() => void handleIncoming(request, false)}
                    onChooseFolder={() => void chooseFolder()}
                  />
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      <section className="rounded-3xl border border-border/70 bg-card/70 p-5 shadow-sm md:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-xl font-semibold">
              Transfer history
            </h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Status updates are saved on this device.
            </p>
          </div>
          {state.history.length > 0 && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy}
              onClick={() => void clearHistory()}
            >
              Clear history
            </Button>
          )}
        </div>
        {state.history.length === 0 ? (
          <p className="mt-5 rounded-xl border border-dashed border-border/70 px-4 py-6 text-center text-sm text-muted-foreground">
            Completed, declined, or failed transfers will appear here.
          </p>
        ) : (
          <div className="mt-4 divide-y divide-border/60">
            {state.history.map((item) => (
              <HistoryRow
                key={item.id}
                item={item}
                progress={progress[item.id]}
                busy={busy}
                onCancel={() => void cancelTransfer(item.id)}
              />
            ))}
          </div>
        )}
      </section>

      {selectedDevice && (
        <div
          className="fixed inset-0 z-50 grid place-items-center bg-black/55 p-4"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) setSelectedDevice(null);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="pairing-title"
            className="w-full max-w-md rounded-3xl border border-border bg-background p-6 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2
                  id="pairing-title"
                  className="font-display text-xl font-semibold"
                >
                  Pair with {selectedDevice.name}
                </h2>
                <p className="mt-1 text-sm text-muted-foreground">
                  Enter the six-digit code shown on the receiving device.
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="size-8"
                aria-label="Close pairing dialog"
                onClick={() => setSelectedDevice(null)}
              >
                <X className="size-4" />
              </Button>
            </div>
            <Input
              autoFocus
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={pairingCode}
              onChange={(event) =>
                setPairingCode(
                  event.target.value.replace(/\D/g, "").slice(0, 6),
                )
              }
              placeholder="000000"
              className="mt-5 h-14 text-center font-mono text-2xl tracking-[0.45em]"
              aria-label="Pairing code"
            />
            <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
              <ShieldCheck className="size-3.5 text-primary" />
              This device’s TLS certificate is verified before sending.
            </p>
            <div className="mt-6 flex justify-end gap-2">
              <Button variant="outline" onClick={() => setSelectedDevice(null)}>
                Cancel
              </Button>
              <Button
                disabled={
                  busy ||
                  pairingCode.length !== 6 ||
                  state.selectedFiles.length === 0
                }
                onClick={sendFiles}
              >
                {busy && <LoaderCircle className="mr-2 size-4 animate-spin" />}
                Send securely
              </Button>
            </div>
          </div>
        </div>
      )}

      {!ready && (
        <div className="fixed inset-x-0 bottom-5 z-40 flex justify-center">
          <Badge variant="outline" className="gap-2 bg-background/90 px-3 py-2">
            <LoaderCircle className="size-3.5 animate-spin" />
            Connecting to Android Transfer
          </Badge>
        </div>
      )}
    </PageContainer>
  );
}

function TransferHeader() {
  return (
    <div className="relative overflow-hidden rounded-[28px] border border-border/70 bg-[linear-gradient(135deg,rgba(20,84,79,.42),rgba(13,18,23,.78)_58%,rgba(6,10,13,.96))] px-5 py-7 md:px-8 md:py-9">
      <div className="pointer-events-none absolute -top-28 right-[-60px] size-72 rounded-full bg-primary/10 blur-3xl" />
      <div className="relative max-w-2xl">
        <Badge
          variant="outline"
          className="mb-4 border-primary/30 bg-primary/10 text-primary"
        >
          <ShieldCheck className="mr-1.5 size-3" />
          Local network · No cloud relay
        </Badge>
        <h1 className="font-display text-3xl font-semibold tracking-tight md:text-5xl">
          MediaDock Transfer
          <span className="block text-primary">Your files stay yours.</span>
        </h1>
        <p className="mt-3 max-w-xl text-sm leading-6 text-muted-foreground md:text-base">
          Discover nearby MediaDock devices, securely send multiple files, and
          approve every incoming transfer. Files are verified before they are
          saved.
        </p>
      </div>
    </div>
  );
}

function IncomingRequestCard({
  request,
  hasDestination,
  busy,
  onAccept,
  onReject,
  onChooseFolder,
}: {
  request: IncomingTransfer;
  hasDestination: boolean;
  busy: boolean;
  onAccept: () => void;
  onReject: () => void;
  onChooseFolder: () => void;
}) {
  return (
    <div className="rounded-2xl border border-border/70 p-4">
      <div className="flex items-start gap-3">
        <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
          <ArrowDownToLine className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold">
            {request.senderName} wants to send files
          </p>
          <ul className="mt-2 space-y-1">
            {request.files.map((file) => (
              <li
                key={`${file.name}-${file.sizeBytes}`}
                className="flex justify-between gap-3 text-xs text-muted-foreground"
              >
                <span className="truncate">{file.name}</span>
                <span className="shrink-0">
                  {formatFileSize(file.sizeBytes)}
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs font-medium">
            Total: {formatFileSize(request.totalBytes)}
          </p>
        </div>
      </div>
      {!hasDestination && (
        <div className="mt-3 rounded-xl bg-muted/50 p-3 text-xs text-muted-foreground">
          Choose a destination folder before approving this request.
          <Button
            variant="link"
            size="sm"
            className="ml-1 h-auto p-0"
            onClick={onChooseFolder}
          >
            Choose folder
          </Button>
        </div>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="outline" size="sm" disabled={busy} onClick={onReject}>
          Decline
        </Button>
        <Button size="sm" disabled={busy || !hasDestination} onClick={onAccept}>
          <Check className="mr-1.5 size-4" />
          Accept
        </Button>
      </div>
    </div>
  );
}

function HistoryRow({
  item,
  progress,
  busy,
  onCancel,
}: {
  item: TransferHistoryEntry;
  progress?: Progress;
  busy: boolean;
  onCancel: () => void;
}) {
  const active = [
    "preparing",
    "connecting",
    "transferring",
    "waiting",
  ].includes(item.status);
  const percentage =
    progress && progress.totalBytes > 0
      ? Math.min(
          100,
          Math.round((progress.transferredBytes / progress.totalBytes) * 100),
        )
      : item.status === "completed"
        ? 100
        : 0;
  const details = item.fileNames.join(", ");

  return (
    <div className="flex items-start gap-3 py-4">
      <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-muted/60">
        {item.status === "completed" ? (
          <CheckCircle2 className="size-4 text-primary" />
        ) : item.status === "failed" ? (
          <CircleAlert className="size-4 text-destructive" />
        ) : active ? (
          <LoaderCircle className="size-4 animate-spin text-primary" />
        ) : (
          <Clock3 className="size-4 text-muted-foreground" />
        )}
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <p className="text-sm font-medium">
            {item.direction === "sent" ? "Sent to" : "Received from"}{" "}
            {item.peerName}
          </p>
          <Badge variant={item.status === "failed" ? "destructive" : "outline"}>
            {item.status}
          </Badge>
        </div>
        <p
          className="mt-1 truncate text-xs text-muted-foreground"
          title={details}
        >
          {details || "File transfer"}
        </p>
        <p className="mt-1 text-xs text-muted-foreground">
          {formatFileSize(item.sizeBytes)} ·{" "}
          {new Date(item.updatedAt).toLocaleString()}
        </p>
        {active && progress && (
          <div className="mt-2">
            <div className="h-1.5 overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full bg-primary transition-[width]"
                style={{ width: `${percentage}%` }}
              />
            </div>
            <p className="mt-1 text-xs text-muted-foreground">
              {formatFileSize(progress.transferredBytes)} of{" "}
              {formatFileSize(progress.totalBytes)}
              {progress.bytesPerSecond > 0
                ? ` · ${formatFileSize(progress.bytesPerSecond)}/s · ~${formatEta(
                    Math.ceil(
                      (progress.totalBytes - progress.transferredBytes) /
                        progress.bytesPerSecond,
                    ),
                  )} left`
                : ""}
            </p>
          </div>
        )}
        {item.error && (
          <p className="mt-1 text-xs text-destructive">{item.error}</p>
        )}
      </div>
      {active && (
        <Button
          variant="ghost"
          size="icon"
          className="size-8 shrink-0"
          aria-label="Cancel transfer"
          disabled={busy}
          onClick={onCancel}
        >
          <X className="size-4" />
        </Button>
      )}
    </div>
  );
}

function formatFileSize(sizeBytes: number) {
  return sizeBytes < 0 ? "Size unknown" : formatBytes(sizeBytes);
}

function formatEta(seconds: number) {
  const minutes = Math.floor(seconds / 60);
  const remaining = seconds % 60;
  return minutes > 0
    ? `${minutes}m ${remaining.toString().padStart(2, "0")}s`
    : `${remaining}s`;
}

function errorMessage(reason: unknown, fallback: string) {
  if (reason instanceof Error && reason.message) return reason.message;
  if (typeof reason === "string" && reason) return reason;
  return fallback;
}
