# Local Docker setup

Docker Compose builds the React app as a static SPA and runs Nginx to serve its
files directly. Nginx publishes port `5175` on this machine and on the local
network, serves client-side routes and assets, and forwards `/api/` requests to
the private FastAPI/yt-dlp backend. Vite is used only during the image build;
`npm run dev` remains available for local development on port `5174`. This
Docker stack uses HTTP and is intended for local/LAN use, not direct public
internet exposure. It does not change the existing Cloudflare Worker
configuration or deploy anything to Cloudflare.

Other devices on your LAN can reach the host Vite development server using this
computer's LAN IP and port `5174`, or the Nginx-served Docker app using the PC's
LAN IP and port `5175`. On a phone, use `http://<PC-LAN-IP>:5175` (for example,
`http://192.168.100.83:5175`) while both devices are on the same network. If
Windows Firewall blocks access on a trusted home network, set that Wi-Fi network
to the Private profile in Windows and allow Docker Desktop or TCP port `5175` on
the Private profile only. Do not open the port on a Public network. The LAN IP may
change; reserve it on your router or update the Supabase redirect allow-list when
it changes. For LAN sign-in, allow
`http://<PC-LAN-IP>:5175/auth/callback` in Supabase Auth redirect URLs.

LAN access is not public internet access. Do not forward the development server
port through your router; use a production deployment or an authenticated TLS
tunnel/reverse proxy for internet access.

Create the local backend settings file once:

```powershell
Copy-Item backend\docker.env.example backend\docker.env
```

Set `SECRET_KEY` in `backend\docker.env` to a unique random value. For optional
Supabase sign-in, set `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (or
`VITE_SUPABASE_ANON_KEY`) in the repository-root `.env`. Those `VITE_` values are
public browser configuration; never put a Supabase service-role key or other
server secret in the root `.env`.

Start the app:

```powershell
docker compose up --build -d
docker compose ps
```

Stop it with `docker compose down`. The browser writes completed media to the
folder you select in **Settings**. The backend temporarily stages each download
under the ignored `data\` folder and, when folder access is available, streams it
to that browser folder when complete and removes its server copy while keeping
the user's media metadata in the database. Back up the selected device folder
to preserve your media. The backend
uses the PostgreSQL database configured by `DATABASE_URL` in
`backend\docker.env`; Compose does not create that database. If `DATABASE_URL`
is unset, the backend falls back to SQLite in the persisted storage folder.

Signed-in library and history metadata remains in the database; media bytes are
kept in the selected device folder. Guest sessions are isolated per tab and are
cleared when the tab closes (with a seven-day server-side expiry as a fallback).
Already-saved device files are intentionally left in place when a guest tab
closes. The browser does not expose total drive capacity/free space, so the app
reports the size of its own tracked media rather than claiming the whole drive's
free space.

Direct folder access requires a browser with the File System Access API
(currently Chrome or Edge) and a secure context: use `http://localhost:5175` on
the Docker host, or serve the app over HTTPS for access from another device.
The plain HTTP LAN address (`http://<PC-LAN-IP>:5175`) can serve the app, but
browsers do not permit this folder API there. When folder access is supported,
choose the folder in Settings before starting a download; the app asks for
permission and automatically transfers each completed download. If folder
access is unavailable, the app sends completed files through the browser's
standard download flow instead. The browser chooses the download location, and
whether it shows a Save As prompt depends on the browser's "Ask where to save
each file" preference (Chrome: `chrome://settings/downloads`; Edge:
`edge://settings/downloads`). The app keeps its staged server copy because it
cannot confirm that the browser saved the file.

Backend settings are read from `backend\docker.env`, mounted read-only at runtime
as a Docker secret. They are not copied into either image or passed as container
environment variables. Docker build contexts exclude local environment files,
dependencies, and downloaded media. A Docker host administrator can still access
the mounted source file, so keep the host secure and do not commit it.

The frontend build only receives the Supabase URL and publishable/anon key,
which are intended to be visible to browsers. `SUPABASE_SERVICE_ROLE_KEY`,
`DATABASE_URL`, `SUPABASE_JWT_SECRET`, and `SECRET_KEY` must remain in the
backend settings file.

## Video Converter

The **Video Converter** accepts a video upload up to 5,048 MB and queues a
background FFmpeg job for 1080p, 720p, 480p, or 360p MP4 output. It preserves
aspect ratio, does not upscale smaller sources, and saves completed files using
the device download destination configured in Settings. The backend Docker
image includes FFmpeg and FFprobe.

On an existing backend database, apply the Alembic migration before deploying
this feature so file-size columns can store videos larger than 2 GB. From
`backend\`, run `python -m alembic upgrade head` with the deployed database
credentials. The
`MAX_VIDEO_UPLOAD_BYTES` backend setting defaults to `5048000000`; if you
override it, set `VITE_MAX_VIDEO_UPLOAD_BYTES` to the same value before building
the app. Configure the hosting proxy to accept request bodies at least this
large and allow enough persistent disk space for the source and converted
output (approximately twice the upload size plus reserve space). If the backend
deploys from `version/supabase-online`, merge the backend changes and migration
into that branch before using the converter from the Android branch.

## Video Compressor

The **Video Compressor** accepts a video upload up to `MAX_VIDEO_UPLOAD_BYTES`
and queues a background FFmpeg job that preserves the source resolution and
encodes H.264 at CRF 28 with the `medium` preset and AAC audio. CRF 28 favors
smaller output files, but compression results depend on the source; an already
compressed video may not get smaller. The output MP4 is saved using the device
download destination configured in Settings. The backend requires FFmpeg and
FFprobe, sufficient temporary disk space, and hosting request limits that allow
the configured upload size. Deploy the compression API and worker changes
before using this feature from the Android app.

## Audio Extractor

The **Audio Extractor** accepts the same video upload limit and queues a
background FFmpeg job to produce MP3, AAC (in an M4A container), WAV, FLAC, or
OGG Vorbis audio. It selects the source's first audio stream and does not
re-encode the video stream. Completed audio files use the device download
destination configured in Settings. The EthioDeploy backend must include the
audio-extraction API and worker changes before this feature can be used from the
Android app; the same upload proxy and persistent-storage requirements as the
Video Converter apply.

## GIF Maker

The **GIF Maker** uses a video already listed in the Video Library. Users choose
a start time and a clip between 0.5 and 10 seconds; the backend renders an
animated GIF at 12 fps and caps its width at 480 pixels. The completed GIF is
saved using the device download destination configured in Settings. It
re-uploads the selected local video to the backend, so the hosting proxy must
allow multipart uploads up to `MAX_VIDEO_UPLOAD_BYTES` plus multipart overhead.
The backend also needs temporary disk space for the uploaded source and enough
additional space to write the GIF. Deploy the GIF API and worker changes before
using this feature in the Android app.

## HLS Streaming

The **HLS Streaming** page prepares adaptive streams for videos in the Video
Library. Backend-stored sources are encoded directly; device-only videos are
uploaded first and must fit within `MAX_VIDEO_UPLOAD_BYTES`. The worker creates
up to 360p, 480p, 720p, and 1080p H.264/AAC VOD renditions with six-second
segments, omitting resolutions above the source. It caches the master playlist
and segments under the user's managed `.hls` storage directory; these cached
bytes count toward `STORAGE_QUOTA_BYTES` and appear in overview storage usage.
Playback uses a private, one-hour ticket and does not expose backend file paths.
Deploy the HLS API, worker, and guest-cleanup changes together. The backend
needs FFmpeg/FFprobe, persistent storage, proxy upload limits for device-only
videos, and enough free disk space for the source plus generated renditions.
No database migration is required.

## Video previews

The backend generates three JPEG preview frames for each video library item,
at 25%, 50%, and 75% of its duration. Existing videos are queued for a
backfill by the thumbnail-status migration. For videos saved only on a device,
the Video Library provides an upload action so the backend can temporarily
process a copy; this copy is removed after preview generation. Apply all
Alembic migrations with `python -m alembic upgrade head` before deploying, and
ensure the hosting proxy accepts multipart uploads up to
`MAX_VIDEO_UPLOAD_BYTES` plus multipart overhead. The backend needs temporary
disk space for both the parsed upload and its managed copy.

## Backend failover proxy

The Nginx edge proxies `/api/` to a primary backend and can route eligible
failed requests to a standby backend. In the local Compose setup, the default
primary remains `backend:8000`. To add a standby, set `BACKEND_UPSTREAMS` in
the root `.env`:

```dotenv
BACKEND_UPSTREAMS="server backend:8000 max_fails=1 fail_timeout=10s; server 10.0.0.12:8000 backup max_fails=1 fail_timeout=10s;"
```

Use the standby's private/VPN-reachable address. The `backup` designation
keeps normal traffic on the primary; Nginx marks an upstream unavailable after
a failed request and retries connection/time-out and 502/503/504 failures on
the standby. It does not retry a non-idempotent request after its body has
already been sent, avoiding duplicate job submissions. Large API uploads are
accepted up to 5 GiB and may be buffered on the proxy host, so provide enough
temporary disk space.

The browser and Android clients prefer
`https://astrid-downloader.ethiodeploy.xyz/api/v1` and retain
`https://astrid-downloader.ethiodeploy.app/api/v1` as a health-checked fallback.
Builds configured with a relative API path try that same-origin proxy first.
The host selection is performed by the client; it does not configure EthioDeploy
or change `.ethiodeploy/project.json`. To use this Nginx proxy for production,
the existing EthioDeploy hostname must route to the Nginx edge, and
`BACKEND_UPSTREAMS` must point to the existing backend's **origin/private
address** plus the standby. Do not use the public EthioDeploy API hostname as
an upstream once that hostname routes to this proxy, or it will proxy back to
itself. The origin address and the EthioDeploy routing change must be configured
in the hosting environment; this repository cannot change those external
settings. When the `.app` service is restored and should become preferred again,
swap the two production API entries in `src/services/http.ts`.
Both API deployments must allow the deployed app's origin in their CORS
configuration. On a network or gateway failure, read-only requests can be
retried on the healthy host; state-changing requests are not replayed to avoid
duplicate jobs, but subsequent requests use the host selected by the health
check.

Both backend nodes need compatible API versions and access to the same
database and persistent media storage. This proxy provides HTTP request
failover, not coordinated background-worker failover: download/transcode jobs
use in-process queues, so a job already queued on a failed node may not resume
on the standby without additional worker coordination.

## Android APK build

From the repository root, configure the public frontend values
`VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` (or
`VITE_SUPABASE_ANON_KEY`). Production Android builds prefer
`https://astrid-downloader.ethiodeploy.xyz/api/v1` and use the `.app` API as a
health-checked fallback. Set `VITE_API_BASE_URL` to an absolute URL before
building if using another backend. The backend CORS allowlist must include
`https://localhost`, the Android WebView origin.

For Android OAuth sign-in, add this exact URL to **Supabase Dashboard →
Authentication → URL Configuration → Redirect URLs**:

```text
com.mediadock.app://auth-callback
```

The Android app opens Google or GitHub in the system browser and returns to this
custom URL to complete the PKCE session. The Cloudflare web app continues to
use its normal `/auth/callback` URL. Download history and completed-library
metadata are cached on Android for guest and signed-in users; signed-in metadata
is also stored by the backend in the configured database. Android overview
counts and library pages combine the account records with this device cache.
While MediaDock is open, its navigation, settings, device media, and locally
saved download history/library remain available without a connection. An
offline notice explains that link analysis and downloads require internet
access. The header status dot separately shows whether the backend is reachable;
backend outages do not replace locally cached history or completed-media data.
On the Android **New Download** page, clipboard contents are never read
automatically. Use **Paste** to choose the clipboard link explicitly, or share a
text link from another app to open MediaDock with that shared link ready for
analysis. This prevents an older copied URL from overriding a newly shared
link. Downloads are limited to public, accessible sources supported by yt-dlp;
platform logins, private media, DRM, and anti-bot blocks can prevent analysis
or downloading.
**Clear history** removes history metadata from both places but leaves
downloaded media files intact. Clearing Android app storage also removes its
local metadata. Android downloads are saved to the shared
`Downloads/MediaDock/` folder, organized into media-type subfolders. Android 10
and newer use scoped storage, so no broad storage permission prompt is needed;
older Android versions request storage access when saving. Opening **Device
Media** separately requests Android's audio/video read permissions to list
phone media; it does not request all-files access. Browser downloads and folder
selection on the web are unchanged. The Android app checks existing media
permissions when Device Media opens, so previously approved access is reused.
Device Media separates video and audio, groups items by their on-device
folders, supports grid/list card layouts, and opens an item when its card is
selected. Embedded audio artwork and high-resolution video thumbnails are shown
when Android can provide them.
MP4 downloads prefer H.264/AAC sources for broader phone playback support.
Android asks once for notification permission when the first device download is
queued; when enabled, a status-bar notification appears after the file is saved.

Build and sync the Android web assets from the repository root:

```powershell
npm run build:android
npx cap sync android
```

Then build the APK:

```powershell
Set-Location android
.\gradlew.bat assembleDebug
```

The debug APK is written to
`android\app\build\outputs\apk\debug\app-debug.apk`.

To build a release APK with the latest frontend and synced native assets, run
this from the repository root:

```powershell
npm run build:android:release
```

Each run increments `versionCode` and the patch part of `versionName`, stored in
`android\version.properties`. Commit that file so later builds continue from the
same version. To make a minor or major release instead, set
`MEDIADOCK_VERSION_BUMP` to `minor` or `major` in the build environment before
running the command; the default is `patch`. Failed build attempts may leave a
version number unused, which is safe for Android release numbering.

Use JDK 21 (JDK 17 through 24 are supported by the current Gradle wrapper). Set
`MEDIADOCK_KEYSTORE_PATH`, `MEDIADOCK_STORE_PASSWORD`, and
`MEDIADOCK_KEY_PASSWORD` in the root `.env` file or build environment. The
release script loads those values without printing them and stops before
incrementing the app version if signing is not configured. The APK is written under
`android\app\build\outputs\apk\release\`.

### Android app updates

The Android Settings page can check a hosted update manifest and offer to
download and install a newer APK. Set
`VITE_ANDROID_UPDATE_MANIFEST_URL` to the HTTPS URL of a JSON file before
building the app. The manifest must include `versionCode`, `versionName`, and
`downloadUrl`; `releaseNotes` is optional:

```json
{
  "versionCode": 12,
  "versionName": "1.0.11",
  "downloadUrl": "https://downloads.example.com/MediaDock.apk",
  "releaseNotes": "Improvements and fixes"
}
```

Increase `versionCode` for every Android release. The APK must be signed with
the same release key as the installed app. Android may ask the user to allow
MediaDock to install apps from this source, and the user must confirm the
installation.

When an update download starts, MediaDock shows an Android notification with
download progress and a completion or failure status. If notifications are
denied or disabled, the download continues and MediaDock explains that progress
notifications are unavailable.

Android checks the latest stable GitHub Release in
`Andydennyz/Astrid_Downloader` first. Keep its tag in `vMAJOR.MINOR.PATCH`
format, upload the APK asset as `Media-dock.apk`, and include `version code N`
in the release notes (for example, `Android release 1.0.12 (version code 13).`).
If GitHub's release API is rate-limited, the app reads
`android/version.properties` from the `version/android-apk-supabase` branch and
builds the matching release download URL; update and commit those version
properties before publishing each release.
If GitHub has no newer version or its check fails, the app checks the website
manifest as a secondary source. A newer GitHub release takes priority; if its
check succeeds but finds no update and the website has a newer published build,
the website update is offered instead.

## MediaDock Transfer

MediaDock Transfer is currently available in the Android app and sends files
directly between nearby MediaDock devices; it does not use a cloud relay. Put
both devices on the same Wi-Fi network or hotspot, open **Transfer** on each,
and turn on receiving on the destination device. Choose its receive folder and
share the displayed six-digit pairing code with the sender. The sender selects
files using Android's document picker, chooses the receiving device, enters its
code, and starts the request. The receiver reviews the file list and must
approve it before data is written.

Allow Android notifications when prompted so the receiver gets an alert for
incoming requests while MediaDock is in the background. Requests still appear
in the Transfer page if notifications are disabled. Receiving works on a local
Wi-Fi or hotspot connection without requiring internet access.

The connection uses TLS with an elliptic-curve device certificate pinned by its
fingerprint. Files are streamed in chunks and checked with SHA-256 before they
are finalized in the chosen folder; existing files are not overwritten. Android
keeps receiving and active transfers in a foreground service while the app is
backgrounded. Transfer history is stored locally on each device.

Pairing codes expire after ten minutes and can be regenerated while receiving
is on. Stopping receiving prevents new connections; an active transfer can be
cancelled from the history list, which closes its connection and removes any
incomplete temporary file. Interrupted transfers are recorded as failed;
automatic pause/resume is not supported, so select the files and start a new
transfer to retry. Local network discovery can be blocked by Wi-Fi client
isolation or network firewall rules.

## Direct media player

The Direct Player page opens direct HTTP(S) video/audio URLs, HLS/M3U8 streams,
and local media selected through the device file picker. HLS playback uses
hls.js when native browser playback is unavailable; the stream host must allow
cross-origin requests. A pasted HTTP URL must return playable media bytes, not
a webpage or download landing page. Common MP4/WebM files are the best choice;
container and codec support varies by device, and MKV is not guaranteed. M3U
files may be playlists rather than media streams. Use the file picker or Device
Media for files stored on the phone; filesystem paths such as `/storage/...`
cannot be opened as web URLs. Webpage links, DRM-protected media, and RTSP are
not supported by this player.

After analyzing a link on **New Download**, use **Watch without downloading** or
**Listen without downloading** to stream a supported platform source in the app.
The backend relays the progressive stream to the player; it does not save a copy
to the phone, but the stream uses backend bandwidth. Sources that only provide
segmented HLS, DRM-protected media, or require platform login/cookies may not
preview. Library playback also stays inside the app and can be closed with the
back button or **Back to app**.

## M3U playlists

The Playlists page imports channel-style `.m3u` catalogs from HTTP(S) URLs,
validates their contents before saving, and displays available channel names,
groups, and logos. Saved playlists and favorites are stored in the current
device/browser only. The playlist host must allow cross-origin requests (CORS)
for the browser to import it. HLS `.m3u8` stream playlists are not channel
catalogs; open those from Direct Player.
Use JDK 17 through 24 for the current Gradle wrapper (JDK 21 is recommended);
Java 25 is not supported by this Gradle version.

## Vite template notes

# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is enabled on this template. See [this documentation](https://react.dev/learn/react-compiler) for more information.

Note: This will impact Vite dev & build performances.
You can also try [the experimental native React Compiler support in plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react/README.md#rust-react-compiler) by using `compiler: true` in the plugin options instead of using the Babel plugin.

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type-aware lint rules:

```js
export default defineConfig([
  globalIgnores(["dist"]),
  {
    files: ["**/*.{ts,tsx}"],
    extends: [
      // Other configs...

      // Remove tseslint.configs.recommended and replace with this
      tseslint.configs.recommendedTypeChecked,
      // Alternatively, use this for stricter rules
      tseslint.configs.strictTypeChecked,
      // Optionally, add this for stylistic rules
      tseslint.configs.stylisticTypeChecked,

      // Other configs...
    ],
    languageOptions: {
      parserOptions: {
        project: ["./tsconfig.node.json", "./tsconfig.app.json"],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
]);
```

You can also install [eslint-plugin-react-x](https://npmx.dev/package/eslint-plugin-react-x) and [eslint-plugin-react-dom](https://npmx.dev/package/eslint-plugin-react-dom) for React-specific lint rules:

```js
// eslint.config.js
import reactX from "eslint-plugin-react-x";
import reactDom from "eslint-plugin-react-dom";

export default defineConfig([
  globalIgnores(["dist"]),
  {
    files: ["**/*.{ts,tsx}"],
    extends: [
      // Other configs...
      // Enable lint rules for React
      reactX.configs["recommended-typescript"],
      // Enable lint rules for React DOM
      reactDom.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        project: ["./tsconfig.node.json", "./tsconfig.app.json"],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
]);
```
