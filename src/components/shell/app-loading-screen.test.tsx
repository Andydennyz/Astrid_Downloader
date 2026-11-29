import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import AppLoadingScreen from "./app-loading-screen.tsx";

describe("app loading screen", () => {
  it("shows a branded workspace loader without sign-in status text", () => {
    render(<AppLoadingScreen />);

    expect(
      screen.getByRole("status", { name: "Preparing MediaDock" }),
    ).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "Getting your workspace ready" }),
    ).toBeVisible();
    expect(screen.queryByText(/checking your sign-in session/i)).toBeNull();
  });
});
