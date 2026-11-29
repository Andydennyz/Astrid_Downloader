import { ServiceError, errorMessage } from "@/services/errors.ts";

export const BACKEND_UNAVAILABLE_MESSAGE =
  "MediaDock’s server isn’t available at the moment. Please try again later.";

export const INTERNET_UNAVAILABLE_MESSAGE =
  "No internet connection. Connect to the internet and try again.";

export function isBackendUnavailableError(error: unknown): boolean {
  return (
    error instanceof ServiceError &&
    (error.code === "UNAVAILABLE" || error.code === "NETWORK")
  );
}

export function onlineServiceErrorMessage(
  error: unknown,
  fallback: string,
): string {
  if (isBackendUnavailableError(error)) {
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      return INTERNET_UNAVAILABLE_MESSAGE;
    }
    if (typeof navigator === "undefined" || navigator.onLine) {
      return BACKEND_UNAVAILABLE_MESSAGE;
    }
  }
  return errorMessage(error, fallback);
}
