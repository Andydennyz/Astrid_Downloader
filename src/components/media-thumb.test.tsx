import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import MediaThumb from "./media-thumb.tsx";

describe("MediaThumb", () => {
  it("shows a media-kind icon when no thumbnail is available", () => {
    const { container } = render(
      <MediaThumb src="" alt="Local video" kind="video" />,
    );

    expect(screen.queryByRole("img", { name: "Local video" })).toBeNull();
    expect(container.querySelector("svg")).not.toBeNull();
  });

  it("falls back to the media-kind icon when the thumbnail cannot load", () => {
    render(
      <MediaThumb
        src="file:///missing-thumbnail.jpg"
        alt="Local audio"
        kind="audio"
      />,
    );

    fireEvent.error(screen.getByRole("img", { name: "Local audio" }));
    expect(screen.queryByRole("img", { name: "Local audio" })).toBeNull();
    expect(document.querySelector("svg")).not.toBeNull();
  });
});
