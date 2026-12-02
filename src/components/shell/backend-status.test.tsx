import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NetworkStatusContext } from "@/components/providers/network-status-context.ts";
import { NetworkStatusProvider } from "@/components/providers/network-status.tsx";
import { BackendStatus, OfflineNotice } from "./backend-status.tsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("network status indicators", () => {
  it("shows an offline notice and exposes backend reachability accessibly", () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ status: "ok" }), { status: 200 }),
        ),
    );

    render(
      <NetworkStatusProvider>
        <BackendStatus />
        <OfflineNotice />
      </NetworkStatusProvider>,
    );
    fireEvent(window, new Event("offline"));

    expect(
      screen.getByText(
        /You’re offline\. Connect to the internet to analyze links or download media/,
      ),
    ).toBeVisible();
    expect(
      screen.getByRole("status", { name: "Backend unavailable" }),
    ).toBeVisible();
  });

  it("renders distinct animated checking and reachable states", () => {
    const { rerender } = render(
      <NetworkStatusContext
        value={{
          isOnline: true,
          backendReachable: null,
          reportBackendReachable: vi.fn(),
        }}
      >
        <BackendStatus />
      </NetworkStatusContext>,
    );

    expect(
      screen.getByRole("status", { name: "Checking backend connection" }),
    ).toBeVisible();
    expect(screen.getByText("Checking")).toBeVisible();
    expect(screen.getByRole("status").querySelector("svg")).toHaveClass(
      "motion-safe:animate-spin",
    );

    rerender(
      <NetworkStatusContext
        value={{
          isOnline: true,
          backendReachable: true,
          reportBackendReachable: vi.fn(),
        }}
      >
        <BackendStatus />
      </NetworkStatusContext>,
    );

    expect(
      screen.getByRole("status", { name: "Backend connected" }),
    ).toBeVisible();
    expect(screen.getByText("Online")).toBeVisible();
    expect(screen.getByRole("status").querySelector("svg")).not.toHaveClass(
      "motion-safe:animate-spin",
    );
  });

  it("shows backend outage separately from device internet connectivity", () => {
    render(
      <NetworkStatusContext
        value={{
          isOnline: true,
          backendReachable: false,
          reportBackendReachable: vi.fn(),
        }}
      >
        <BackendStatus />
        <OfflineNotice />
      </NetworkStatusContext>,
    );

    expect(
      screen.getByRole("status", { name: "Backend unavailable" }),
    ).toBeVisible();
    expect(
      screen.getByText(/backend is temporarily unavailable/i),
    ).toBeVisible();
    expect(screen.queryByText(/You’re offline/)).not.toBeInTheDocument();
  });
});
