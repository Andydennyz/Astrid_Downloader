import { useCallback, useEffect, useRef, useState } from "react";
import { getServices } from "@/services/index.ts";
import { NetworkStatusContext } from "./network-status-context.ts";

const BACKEND_WAKE_ESTIMATE_SECONDS = 60;
const BACKEND_RETRY_INTERVAL_MS = 5_000;
const BACKEND_NORMAL_INTERVAL_MS = 30_000;

export function NetworkStatusProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  const [isOnline, setIsOnline] = useState(
    () => typeof navigator === "undefined" || navigator.onLine,
  );
  const [backendReachable, setBackendReachable] = useState<boolean | null>(
    null,
  );
  const [backendWakeSecondsRemaining, setBackendWakeSecondsRemaining] =
    useState<number | null>(null);
  const isWakeCountdownActive = backendWakeSecondsRemaining !== null;
  const isOnlineRef = useRef(isOnline);
  const wakeDeadlineRef = useRef<number | null>(null);

  const reportBackendReachable = useCallback((reachable: boolean) => {
    setBackendReachable(reachable);
    if (reachable || !isOnlineRef.current) {
      wakeDeadlineRef.current = null;
      setBackendWakeSecondsRemaining(null);
      return;
    }
    if (wakeDeadlineRef.current === null) {
      const deadline = Date.now() + BACKEND_WAKE_ESTIMATE_SECONDS * 1000;
      wakeDeadlineRef.current = deadline;
      setBackendWakeSecondsRemaining(BACKEND_WAKE_ESTIMATE_SECONDS);
    }
  }, []);

  useEffect(() => {
    let active = true;
    let checkId = 0;

    const checkBackend = async () => {
      const currentCheck = ++checkId;
      if (!navigator.onLine) {
        reportBackendReachable(false);
        return;
      }
      const reachable = await getServices().connectivity.checkBackend();
      if (active && currentCheck === checkId) {
        reportBackendReachable(reachable);
      }
    };
    const handleOnline = () => {
      isOnlineRef.current = true;
      setIsOnline(true);
      void checkBackend();
    };
    const handleOffline = () => {
      checkId += 1;
      isOnlineRef.current = false;
      setIsOnline(false);
      reportBackendReachable(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    void checkBackend();
    const intervalId = isOnline
      ? window.setInterval(
          () => void checkBackend(),
          backendReachable === false
            ? BACKEND_RETRY_INTERVAL_MS
            : BACKEND_NORMAL_INTERVAL_MS,
        )
      : null;

    return () => {
      active = false;
      checkId += 1;
      if (intervalId !== null) window.clearInterval(intervalId);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [backendReachable, isOnline, reportBackendReachable]);

  useEffect(() => {
    if (!isWakeCountdownActive) return;
    const deadline = wakeDeadlineRef.current;
    if (deadline === null) return;
    const updateCountdown = () => {
      setBackendWakeSecondsRemaining(
        Math.max(0, Math.ceil((deadline - Date.now()) / 1000)),
      );
    };
    const intervalId = window.setInterval(updateCountdown, 1000);
    return () => window.clearInterval(intervalId);
  }, [isWakeCountdownActive]);

  return (
    <NetworkStatusContext
      value={{
        isOnline,
        backendReachable,
        backendWakeSecondsRemaining,
        reportBackendReachable,
      }}
    >
      {children}
    </NetworkStatusContext>
  );
}
