import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bumpReleaseVersion } from "./release-version.mjs";

describe("bumpReleaseVersion", () => {
  let temporaryDirectory;
  let versionFile;

  beforeEach(() => {
    temporaryDirectory = mkdtempSync(join(tmpdir(), "mediadock-version-"));
    versionFile = join(temporaryDirectory, "version.properties");
    writeFileSync(versionFile, "VERSION_CODE=2\nVERSION_NAME=1.0.1\n");
  });

  afterEach(() => {
    rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  it("increments the patch version and code by default", () => {
    expect(bumpReleaseVersion(versionFile)).toEqual({
      versionCode: 3,
      versionName: "1.0.2",
      bumpType: "patch",
    });
    expect(readFileSync(versionFile, "utf8")).toBe(
      "VERSION_CODE=3\nVERSION_NAME=1.0.2\n",
    );
  });

  it.each([
    ["minor", "1.1.0"],
    ["major", "2.0.0"],
  ])("supports a %s release bump", (bumpType, expectedVersionName) => {
    expect(bumpReleaseVersion(versionFile, bumpType)).toMatchObject({
      versionCode: 3,
      versionName: expectedVersionName,
      bumpType,
    });
  });

  it("rejects unsupported bump types", () => {
    expect(() => bumpReleaseVersion(versionFile, "feature")).toThrow(
      /Use patch, minor, or major/,
    );
  });

  it("rejects malformed version properties", () => {
    writeFileSync(versionFile, "VERSION_CODE=2\nVERSION_NAME=1.0\n");
    expect(() => bumpReleaseVersion(versionFile)).toThrow(
      /major\.minor\.patch format/,
    );
  });
});
