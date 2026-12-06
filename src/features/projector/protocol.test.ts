import { describe, expect, it } from "vitest";
import { isProjectorEvent, createProjectorEvent } from "./protocol.ts";

describe("Projector protocol", () => {
  it("creates a strongly typed event", () => {
    const event = createProjectorEvent({
      type: "PAUSE",
      senderId: "host",
      roomId: "room_test",
      position: 12.5,
    }, 7);
    expect(isProjectorEvent(event)).toBe(true);
    expect(event.sequence).toBe(7);
  });

  it("rejects malformed events", () => {
    expect(isProjectorEvent({ type: "PLAY" })).toBe(false);
  });

  it("creates event IDs on WebViews without crypto.randomUUID", () => {
    const originalRandomUUID = crypto.randomUUID;
    Object.defineProperty(crypto, "randomUUID", {
      configurable: true,
      value: undefined,
    });

    try {
      const event = createProjectorEvent(
        { type: "SYNC_REQUEST", senderId: "guest", roomId: "room_test" },
        1,
      );
      expect(event.eventId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    } finally {
      Object.defineProperty(crypto, "randomUUID", {
        configurable: true,
        value: originalRandomUUID,
      });
    }
  });
});
