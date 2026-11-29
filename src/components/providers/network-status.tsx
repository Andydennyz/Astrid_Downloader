import { useCallback, useEffect, useState } from "react";
import { getServices } from "@/services/index.ts";
import { NetworkStatusContext } from "./network-status-context.ts";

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
  const reportBackendReachable = useCallback((reachable: boolean) => {
    setBackendReachable(reachable);
  }, []);

  useEffect(() => {
    let active = true;
    let checkId = 0;

    const checkBackend = async () => {
      const currentCheck = ++checkId;
      if (!navigator.onLine) {
        setBackendReachable(false);
        return;
      }
      const reachable = await getServices().connectivity.checkBackend();
      if (active && currentCheck === checkId) setBackendReachable(reachable);
    };
    const handleOnline = () => {
      setIsOnline(true);
      void checkBackend();
    };
    const handleOffline = () => {
      checkId += 1;
      setIsOnline(false);
      setBackendReachable(false);
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    void checkBackend();
    const intervalId = window.setInterval(() => void checkBackend(), 30_000);

    return () => {
      active = false;
      window.clearInterval(intervalId);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, []);

  return (
    <NetworkStatusContext
      value={{ isOnline, backendReachable, reportBackendReachable }}
    >
      {children}
    </NetworkStatusContext>
  );
}
