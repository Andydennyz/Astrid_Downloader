import { useCallback, useRef, useState } from "react";
import { ServiceError } from "@/services/errors.ts";
import { getServices, type MediaInfo } from "@/services/index.ts";
import { cacheMediaInfo } from "@/services/media-info-cache.ts";
import { useNetworkStatus } from "@/components/providers/network-status-context.ts";
import {
  BACKEND_UNAVAILABLE_MESSAGE,
  INTERNET_UNAVAILABLE_MESSAGE,
  isBackendUnavailableError,
  onlineServiceErrorMessage,
} from "@/services/backend-availability.ts";

export type AnalyzerState =
  | { status: "idle" }
  | { status: "analyzing"; url: string }
  | { status: "ready"; info: MediaInfo }
  | {
      status: "error";
      url: string;
      message: string;
      requiresAuthentication: boolean;
    };

/** Drives the analyze flow and ignores results from superseded requests. */
export function useAnalyzer() {
  const [state, setState] = useState<AnalyzerState>({ status: "idle" });
  const requestId = useRef(0);
  const { reportBackendReachable } = useNetworkStatus();

  const analyze = useCallback(
    async (url: string) => {
      const id = ++requestId.current;
      setState({ status: "analyzing", url });
      try {
        if (typeof navigator !== "undefined" && !navigator.onLine) {
          throw new ServiceError("NETWORK", INTERNET_UNAVAILABLE_MESSAGE);
        }

        const services = getServices();
        const reachable = await services.connectivity.checkBackend();
        if (id !== requestId.current) return;
        reportBackendReachable(reachable);
        if (!reachable) {
          throw new ServiceError("UNAVAILABLE", BACKEND_UNAVAILABLE_MESSAGE);
        }

        const info = await services.media.analyze(url);
        cacheMediaInfo(info);
        if (id === requestId.current) setState({ status: "ready", info });
      } catch (error) {
        if (id === requestId.current) {
          if (
            typeof navigator !== "undefined" &&
            navigator.onLine &&
            isBackendUnavailableError(error)
          ) {
            reportBackendReachable(false);
          }
          setState({
            status: "error",
            url,
            message: onlineServiceErrorMessage(
              error,
              "We couldn’t read that link.",
            ),
            requiresAuthentication:
              error instanceof ServiceError && error.code === "INVALID_STATE",
          });
        }
      }
    },
    [reportBackendReachable],
  );

  const reset = useCallback(() => {
    requestId.current += 1;
    setState({ status: "idle" });
  }, []);

  return { state, analyze, reset };
}
