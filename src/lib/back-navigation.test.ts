import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  dispatchAndroidBack,
  NavigationBackStack,
  registerAndroidBackHandler,
} from "./back-navigation.ts";

describe("Android back navigation", () => {
  let removeHandlers: Array<() => void>;

  beforeEach(() => {
    removeHandlers = [];
  });

  afterEach(() => {
    for (const removeHandler of removeHandlers) removeHandler();
  });

  it("returns to the last route visited and avoids restoring a stale route", () => {
    const stack = new NavigationBackStack();
    stack.track("/");
    stack.track("/device-media");
    stack.track("/projector");

    const previous = stack.back();
    expect(previous).toBe("/device-media");
    stack.track("/device-media");
    expect(stack.back()).toBe("/");
    expect(stack.back()).toBeNull();
  });

  it("releases an overlay before allowing route navigation", () => {
    let playerOpen = true;
    removeHandlers.push(
      registerAndroidBackHandler(() => {
        if (!playerOpen) return false;
        playerOpen = false;
        return true;
      }),
    );

    expect(dispatchAndroidBack()).toBe(true);
    expect(playerOpen).toBe(false);
    expect(dispatchAndroidBack()).toBe(false);
  });

  it("dispatches back to the most recently registered overlay first", () => {
    const calls: string[] = [];
    removeHandlers.push(
      registerAndroidBackHandler(() => {
        calls.push("older");
        return true;
      }),
    );
    removeHandlers.push(
      registerAndroidBackHandler(() => {
        calls.push("newer");
        return true;
      }),
    );

    expect(dispatchAndroidBack()).toBe(true);
    expect(calls).toEqual(["newer"]);
  });
});
