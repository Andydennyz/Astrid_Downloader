# MediaDock Projector

## Architecture

Projector is an isolated `/projector` application module. It uses:

- A React/TanStack home, room creation, room join, and synchronized player interface.
- A typed JSON WebSocket event protocol.
- A native Android Kotlin NanoHTTPD server for media streaming and room WebSockets.
- Android MediaStore for safe opaque media access.
- UDP broadcast discovery on port `47777`.
- QR payloads and manual room-code/IP joining.

The existing MediaDock `MediaPlayer` is reused for video playback. Generic room connection,
participant, reconnection, and authentication state are kept separate from video playback logic.

## Room Protocol

All messages use protocol version `1`, a UUID event ID, a sequence number, a monotonic room
timestamp, sender ID, and room ID. Authentication uses a cryptographically random room token.
Optional room passwords are validated by the native server.

Supported event types include room lifecycle, participant lifecycle, play/pause/seek/resume,
playback state, synchronization requests, media changes, heartbeat, and errors.

## Native Streaming

The host exposes only the active MediaStore media ID. Streaming endpoints require the room token:

- `GET /projector/media/<opaque-media-id>?token=<token>`
- `HEAD /projector/media/<opaque-media-id>?token=<token>`
- Range requests support `206`, `Content-Range`, `Accept-Ranges`, and `Content-Length`.
- `GET /projector/info?code=<room-code>`
- WebSocket `/projector/ws`

The info endpoint requires the room code and rate-limits invalid attempts. Room info responses
include CORS headers for the Android WebView. Password-protected rooms validate the password
before accepting WebSocket events or serving media. The server streams from a bounded
`ContentResolver` input rather than loading the complete file into memory.

## Android Permissions

Projector uses existing MediaStore audio/video read permissions, `INTERNET`,
`ACCESS_NETWORK_STATE`, `ACCESS_WIFI_STATE`, `CAMERA`, `WAKE_LOCK`, notification, and
foreground-service permissions already present or added to the Android manifest. Android
cleartext traffic is enabled for the app because Projector streams directly to LAN IP addresses
over HTTP and WebSocket; keep app-server and other internet traffic on HTTPS.

## Device Testing

Automated frontend and protocol tests cover room event creation and drift rules. Android
verification has compiled the native plugin and debug APK locally.

Physical testing is still required for:

- Two-device Wi-Fi and hotspot connectivity
- QR camera scanning
- UDP discovery across each Android OEM
- Large-file Range seeking
- Multiple simultaneous WebSocket clients
- Local-copy matching and host disconnection/recovery

## Rebuild

```powershell
npm install
npm run build:android
npx cap sync android
cd android
$env:JAVA_HOME="C:\Program Files\Eclipse Adoptium\jdk-21.0.13.10002-hotspot"
.\gradlew.bat :app:assembleDebug
```
