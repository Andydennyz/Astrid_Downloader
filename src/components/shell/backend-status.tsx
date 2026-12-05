import { CircleCheck, LoaderCircle, ServerCrash, WifiOff } from "lucide-react";
import { useNetworkStatus } from "@/components/providers/network-status-context.ts";

export function BackendStatus() {
  const {
    backendReachable,
    backendWakeSecondsRemaining = null,
    isOnline,
  } = useNetworkStatus();
  const isWaking =
    isOnline &&
    backendReachable === false &&
    backendWakeSecondsRemaining !== null;
  const label =
    backendReachable === null
      ? "Checking backend connection"
      : backendReachable
        ? "Backend connected"
        : isWaking
          ? "Backend waking"
          : "Backend unavailable";
  const StatusIcon =
    backendReachable === null
      ? LoaderCircle
      : backendReachable
        ? CircleCheck
        : isWaking
          ? LoaderCircle
          : ServerCrash;
  const wakeCountdown =
    backendWakeSecondsRemaining === null
      ? ""
      : ` ${Math.floor(backendWakeSecondsRemaining / 60)
          .toString()
          .padStart(2, "0")}:${(backendWakeSecondsRemaining % 60)
          .toString()
          .padStart(2, "0")}`;

  return (
    <div
      role="status"
      aria-label={label}
      title={`${label}.${backendReachable === false ? " A service update or temporary outage may be in progress." : ""}${isWaking ? ` Estimated startup window:${wakeCountdown}.` : ""} Status refreshes automatically.`}
      className={`group relative flex size-9 shrink-0 items-center justify-center rounded-full border shadow-sm transition-colors xl:h-10 xl:w-auto xl:justify-start xl:gap-2 xl:px-2.5 ${
        backendReachable === null
          ? "border-sky-400/25 bg-sky-500/10 text-sky-700 dark:text-sky-300"
          : backendReachable
            ? "border-emerald-400/30 bg-gradient-to-r from-emerald-500/10 to-teal-500/15 text-emerald-700 shadow-emerald-500/10 dark:text-emerald-300"
            : isWaking
              ? "border-amber-400/25 bg-amber-500/10 text-amber-700 dark:text-amber-300"
              : "border-rose-400/25 bg-rose-500/10 text-rose-700 dark:text-rose-300"
      }`}
    >
      <span className="relative grid size-6 shrink-0 place-items-center">
        {backendReachable === false && !isWaking && (
          <span
            aria-hidden="true"
            className="absolute inset-0 rounded-full bg-rose-500/20 motion-safe:animate-ping"
          />
        )}
        {(backendReachable === true || isWaking) && (
          <span
            aria-hidden="true"
            className={`absolute inset-0 rounded-full motion-safe:animate-pulse ${
              isWaking ? "bg-amber-500/15" : "bg-emerald-500/15"
            }`}
          />
        )}
        <StatusIcon
          aria-hidden="true"
          className={`relative size-[18px] ${
            backendReachable === null || isWaking
              ? "motion-safe:animate-spin"
              : ""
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
                : isWaking
                  ? "bg-amber-400"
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
              : isWaking
                ? backendWakeSecondsRemaining === 0
                  ? "Checking"
                  : `Waking${wakeCountdown}`
                : "Unavailable"}
        </span>
      </span>
    </div>
  );
}

export function OfflineNotice() {
  const {
    isOnline,
    backendReachable,
    backendWakeSecondsRemaining = null,
  } = useNetworkStatus();
  if (isOnline && backendReachable !== false) return null;
  const wakeCountdown =
    backendWakeSecondsRemaining === null
      ? null
      : `${Math.floor(backendWakeSecondsRemaining / 60)
          .toString()
          .padStart(2, "0")}:${(backendWakeSecondsRemaining % 60)
          .toString()
          .padStart(2, "0")}`;

  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-b border-amber-500/25 bg-amber-500/10 px-4 py-2.5 text-sm text-foreground md:px-6"
    >
      {isOnline ? (
        <ServerCrash className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
      ) : (
        <WifiOff className="size-4 shrink-0 text-amber-600 dark:text-amber-400" />
      )}
      <p>
        {isOnline
          ? `MediaDock’s backend is temporarily unavailable. A service update may be in progress; the app will check again automatically.${wakeCountdown === null ? "" : backendWakeSecondsRemaining === 0 ? " The estimated startup window has elapsed; we’re still checking until the backend responds." : ` Estimated startup window: ${wakeCountdown}.`}`
          : "You’re offline. Connect to the internet to analyze links or download media. Your saved library and history remain available."}
      </p>
    </div>
  );
}
