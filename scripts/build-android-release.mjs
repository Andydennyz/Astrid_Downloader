import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";
import { bumpReleaseVersion } from "./release-version.mjs";

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const androidRoot = resolve(projectRoot, "android");
const isWindows = process.platform === "win32";
const shell = isWindows;

function run(command, args, cwd) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell,
  });

  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const signingVariables = [
  "MEDIADOCK_KEYSTORE_PATH",
  "MEDIADOCK_STORE_PASSWORD",
  "MEDIADOCK_KEY_PASSWORD",
];
const fileEnv = loadEnv("production", projectRoot, "MEDIADOCK_");
for (const name of signingVariables) {
  const value = process.env[name] || fileEnv[name];
  if (value) process.env[name] = value;
}

const missingSigningVariables = signingVariables.filter(
  (name) => !process.env[name],
);

if (missingSigningVariables.length > 0) {
  throw new Error(
    `Release signing is required. Set ${missingSigningVariables.join(", ")} in the root .env file or build environment; refusing to produce an unsigned APK.`,
  );
}

const releaseVersion = bumpReleaseVersion(
  resolve(androidRoot, "version.properties"),
  process.env.MEDIADOCK_VERSION_BUMP || "patch",
);
console.log(
  `Building release ${releaseVersion.versionName} (versionCode ${releaseVersion.versionCode}; ${releaseVersion.bumpType} bump).`,
);

run(isWindows ? "npm.cmd" : "npm", ["run", "build:android"], projectRoot);
run(isWindows ? "npx.cmd" : "npx", ["cap", "sync", "android"], projectRoot);
run(isWindows ? "gradlew.bat" : "./gradlew", ["assembleRelease"], androidRoot);
