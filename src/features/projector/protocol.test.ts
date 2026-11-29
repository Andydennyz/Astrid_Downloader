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
});
