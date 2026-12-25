<div align="center">

# MediaDock

### Your Media. Your Library. Your Control.

A powerful media management application for Android and the web.

Download, convert, compress, stream, organize and transfer your media — all from one unified platform.

<br/>

![React](https://img.shields.io/badge/React-19-61DAFB?style=for-the-badge&logo=react&logoColor=black)
![TypeScript](https://img.shields.io/badge/TypeScript-6-3178C6?style=for-the-badge&logo=typescript&logoColor=white)
![Python](https://img.shields.io/badge/Python-Backend-3776AB?style=for-the-badge&logo=python&logoColor=white)
![FastAPI](https://img.shields.io/badge/FastAPI-Backend-009688?style=for-the-badge&logo=fastapi&logoColor=white)
![Capacitor](https://img.shields.io/badge/Capacitor-Android-119EFF?style=for-the-badge&logo=capacitor&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-Database-3FCF8E?style=for-the-badge&logo=supabase&logoColor=white)

<br/>

**Android Application · Media Management · Full-Stack Architecture**

</div>

---

## Overview

MediaDock is a full-stack media management platform designed to bring multiple media operations into one application.

Built with React and TypeScript, powered by a Python backend, and integrated with native Android capabilities through Capacitor, MediaDock combines powerful media processing with a modern application experience.

Whether you're downloading content, converting videos, extracting audio, managing your device library, or transferring files between nearby devices, MediaDock provides a unified workspace for your media.

## Features

<table>
<tr>
<td width="50%" valign="top">

### 📥 Media Downloader

- Analyze supported media links.
- Inspect available formats and quality.
- Download video and audio.
- Track download progress.
- Manage download history.

</td>
<td width="50%" valign="top">

### 🎬 Video Tools

- Video conversion.
- Multiple output resolutions.
- Video compression.
- GIF generation.
- Background processing.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 🎧 Audio Tools

- Extract audio from video.
- MP3, M4A, WAV, FLAC and OGG.
- Manage extracted audio.
- Organize media collections.

</td>
<td width="50%" valign="top">

### 📺 Media Playback

- Direct media player.
- HLS streaming.
- Adaptive video playback.
- Local media playback.
- M3U playlist management.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 📱 Android Integration

- Native Android application.
- Device media browsing.
- Android download management.
- Local media access.
- Offline access to cached information.

</td>
<td width="50%" valign="top">

### 🔄 MediaDock Transfer

- Device-to-device file transfers.
- Local Wi-Fi and hotspot support.
- Transfer approval.
- File integrity verification.
- No cloud relay required.

</td>
</tr>
</table>

## Technology Stack

MediaDock combines modern frontend technologies, a dedicated media-processing backend and native Android integration.

### Frontend

| Technology | Purpose |
|---|---|
| React 19 | User interface |
| TypeScript | Application logic and type safety |
| Vite | Development and production builds |
| TanStack Router | Application navigation |
| TanStack Query | Server-state management |
| Tailwind CSS 4 | Styling and responsive layouts |
| Base UI | Interface components |
| Lucide React | Icons |
| Motion | Animations |

### Android

| Technology | Purpose |
|---|---|
| Capacitor 8 | Native application integration |
| Android SDK | Android platform |
| Gradle | Android build system |
| Capacitor Filesystem | Device file operations |
| Capacitor App | Native application lifecycle |
| Capacitor File Transfer | File transfer capabilities |

### Backend

| Technology | Purpose |
|---|---|
| Python | Backend programming language |
| FastAPI | API framework |
| Uvicorn | ASGI server |
| yt-dlp | Media extraction and downloading |
| FFmpeg | Media conversion and processing |
| FFprobe | Media inspection |
| SQLAlchemy | Database operations |
| Alembic | Database migrations |
| Pydantic | Data validation |

### Database and Authentication

| Technology | Purpose |
|---|---|
| Supabase | Backend platform |
| PostgreSQL | Persistent database |
| Supabase Auth | User authentication |

### Infrastructure

- Docker and Docker Compose
- Nginx
- Cloudflare-compatible frontend architecture
- Independent frontend and backend components

---

## System Architecture

MediaDock uses a modular architecture that separates the user interface, native Android functionality, backend processing and persistent data.

```mermaid
flowchart TB
    USER["User"]

    subgraph CLIENT["MediaDock Client"]
        WEB["React + TypeScript"]
        CAP["Capacitor Android"]
        UI["Application Interface"]
    end

    subgraph SERVICES["Backend Services"]
        API["FastAPI"]
        YTDLP["yt-dlp"]
        FFMPEG["FFmpeg / FFprobe"]
        JOBS["Media Processing Jobs"]
    end

    subgraph DATA["Data Layer"]
        AUTH["Supabase Auth"]
        DB[("PostgreSQL")]
    end

    subgraph DEVICE["Android Device"]
        STORAGE["Local Media Storage"]
        LIBRARY["Device Media Library"]
        TRANSFER["Nearby Device Transfer"]
    end

    USER --> UI
    UI --> WEB
    WEB --> CAP
    WEB <-->|HTTPS| API

    API --> YTDLP
    API --> FFMPEG
    API --> JOBS

    WEB <-->|Authentication| AUTH
    API <-->|Metadata| DB

    CAP <--> STORAGE
    CAP <--> LIBRARY
    CAP <--> TRANSFER
```

### How MediaDock Works

1. The user interacts with the MediaDock application.
2. The frontend communicates with backend services when an operation requires server-side processing.
3. The backend performs media extraction, processing and conversion.
4. Supabase provides authentication and persistent metadata storage.
5. Android provides native access to device media and local storage.
6. MediaDock Transfer enables direct communication between nearby devices.

---

## MediaDock Transfer

MediaDock includes a device-to-device transfer feature designed for sharing files between nearby Android devices.

Unlike conventional cloud-based file sharing, MediaDock Transfer uses a local network connection.

Its capabilities include:

- Device pairing.
- File selection and transfer approval.
- Encrypted connections.
- Chunked file transmission.
- SHA-256 integrity verification.
- Transfer history.
- Background transfer support.

Transfers take place over a shared Wi-Fi network or hotspot without requiring a cloud relay.

---

## Android Experience

MediaDock's Android application extends the web application with native device capabilities.

Users can:

- Save downloads directly to Android storage.
- Browse locally stored audio and video.
- Access cached media information offline.
- Share media links with MediaDock.
- Receive download notifications.
- Transfer files between nearby devices.
- Check for application updates.

The Android application uses the same core frontend while integrating native capabilities through Capacitor.

---

## Engineering

MediaDock is designed around modularity and separation of responsibilities.

The application separates:

- User interface and application state.
- Native Android functionality.
- Backend media processing.
- Authentication and persistent metadata.
- Local device storage.
- Device-to-device communication.

This architecture allows individual components to evolve independently while maintaining a unified application experience.

---

<div align="center">

## MediaDock

**Your Media. Your Library. Your Control.**

Built with React, Python, Android and a passion for engineering.

</div>
