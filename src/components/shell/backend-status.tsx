import { CircleCheck, LoaderCircle, ServerCrash, WifiOff } from "lucide-react";
import { useNetworkStatus } from "@/components/providers/network-status-context.ts";

export function BackendStatus() {
  const { backendReachable } = useNetworkStatus();
  const label =
    backendReachable === null
      ? "Checking backend connection"
      : backendReachable
        ? "Backend connected"
        : "Backend unavailable";
  const StatusIcon =
    backendReachable === null
      ? LoaderCircle
      : backendReachable
        ? CircleCheck
        : ServerCrash;

  return (
    <div
      role="status"
      aria-label={label}
      title={`${label}. Status refreshes automatically.`}
      className={`group relative flex h-10 shrink-0 items-center gap-2 rounded-full border px-2.5 shadow-sm transition-colors ${
        backendReachable === null
          ? "border-sky-400/25 bg-sky-500/10 text-sky-700 dark:text-sky-300"
          : backendReachable
            ? "border-emerald-400/30 bg-gradient-to-r from-emerald-500/10 to-teal-500/15 text-emerald-700 shadow-emerald-500/10 dark:text-emerald-300"
            : "border-rose-400/25 bg-rose-500/10 text-rose-700 dark:text-rose-300"
      }`}
    >
      <span className="relative grid size-6 shrink-0 place-items-center">
        {backendReachable === false && (
          <span
            aria-hidden="true"
            className="absolute inset-0 rounded-full bg-rose-500/20 motion-safe:animate-ping"
          />
        )}
        {backendReachable === true && (
          <span
            aria-hidden="true"
            className="absolute inset-0 rounded-full bg-emerald-500/15 motion-safe:animate-pulse"
          />
        )}
        <StatusIcon
          aria-hidden="true"
          className={`relative size-[18px] ${
            backendReachable === null ? "motion-safe:animate-spin" : ""
          }`}
          strokeWidth={2.2}
        />
        <span
          aria-hidden="true"
          className={`absolute right-0 bottom-0 size-2.5 rounded-full border-2 border-background ${
            backendReachable === null
              ? "bg-sky-400"
              : backendReachable
                ? "bg-emerald-400 shadow-[0_0_8px_rgb(52_211_153_/_0.9)]"
                : "bg-rose-500"
          }`}
        />
      </span>
      <span className="hidden leading-tight xl:block">
        <span className="block text-[10px] font-medium opacity-70">
          Backend
        </span>
        <span className="block text-xs font-semibold">
          {backendReachable === null
            ? "Checking"
            : backendReachable
              ? "Online"
              : "Unavailable"}
        </span>
      </span>
    </div>
  );
}

export function OfflineNotice() {
  const { isOnline } = useNetworkStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2.5 text-sm text-foreground md:px-6"
    >
      <WifiOff className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
      <p>
        You’re offline. Connect to the internet to analyze links or download
        media. Your saved library and history remain available.
      </p>
    </div>
  );
}
