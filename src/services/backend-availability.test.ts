import { afterEach, describe, expect, it, vi } from "vitest";
import { ServiceError } from "@/services/errors.ts";
import {
  BACKEND_UNAVAILABLE_MESSAGE,
  INTERNET_UNAVAILABLE_MESSAGE,
  isBackendUnavailableError,
  onlineServiceErrorMessage,
} from "./backend-availability.ts";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("backend availability messages", () => {
  it("distinguishes an unreachable server from an offline device", () => {
    vi.stubGlobal("navigator", { onLine: true });
    const networkError = new ServiceError("NETWORK", "fetch failed");

    expect(isBackendUnavailableError(networkError)).toBe(true);
    expect(onlineServiceErrorMessage(networkError, "Fallback")).toBe(
      BACKEND_UNAVAILABLE_MESSAGE,
    );

    vi.stubGlobal("navigator", { onLine: false });
    expect(onlineServiceErrorMessage(networkError, "Fallback")).toBe(
      INTERNET_UNAVAILABLE_MESSAGE,
    );
  });

  it("does not label unrelated errors as a backend outage", () => {
    vi.stubGlobal("navigator", { onLine: true });
    const storageError = new Error("Permission denied");

    expect(isBackendUnavailableError(storageError)).toBe(false);
    expect(onlineServiceErrorMessage(storageError, "Fallback")).toBe(
      "Permission denied",
    );
    expect(
      onlineServiceErrorMessage(
        new ServiceError("INVALID_STATE", "Sign-in required"),
        "Fallback",
      ),
    ).toBe("Sign-in required");
  });
});
