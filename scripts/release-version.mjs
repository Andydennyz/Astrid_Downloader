import { readFileSync, writeFileSync } from "node:fs";

const MAX_ANDROID_VERSION_CODE = 2_100_000_000;
const BUMP_TYPES = new Set(["patch", "minor", "major"]);

export function bumpReleaseVersion(filePath, bumpType = "patch") {
  if (!BUMP_TYPES.has(bumpType)) {
    throw new Error(
      `Unsupported version bump "${bumpType}". Use patch, minor, or major.`,
    );
  }

  const contents = readFileSync(filePath, "utf8");
  const codeLines = [...contents.matchAll(/^VERSION_CODE=(\d+)\r?$/gm)];
  const nameLines = [
    ...contents.matchAll(/^VERSION_NAME=(\d+)\.(\d+)\.(\d+)\r?$/gm),
  ];

  if (codeLines.length !== 1 || nameLines.length !== 1) {
    throw new Error(
      `${filePath} must contain one VERSION_CODE and one VERSION_NAME in major.minor.patch format.`,
    );
  }

  const currentCode = Number(codeLines[0][1]);
  const [major, minor, patch] = nameLines[0].slice(1).map(Number);
  if (
    !Number.isSafeInteger(currentCode) ||
    currentCode < 1 ||
    currentCode >= MAX_ANDROID_VERSION_CODE ||
    ![major, minor, patch].every(Number.isSafeInteger)
  ) {
    throw new Error(
      `${filePath} contains a version outside the supported range.`,
    );
  }

  const nextCode = currentCode + 1;
  const nextName =
    bumpType === "major"
      ? `${major + 1}.0.0`
      : bumpType === "minor"
        ? `${major}.${minor + 1}.0`
        : `${major}.${minor}.${patch + 1}`;
  const nextContents = contents
    .replace(
      /^VERSION_CODE=\d+(\r?)$/m,
      (_, lineEnding) => `VERSION_CODE=${nextCode}${lineEnding}`,
    )
    .replace(
      /^VERSION_NAME=\d+\.\d+\.\d+(\r?)$/m,
      (_, lineEnding) => `VERSION_NAME=${nextName}${lineEnding}`,
    );

  writeFileSync(filePath, nextContents);
  return { versionCode: nextCode, versionName: nextName, bumpType };
}
