<div align="center">

# 🎬 MediaDock

### YOUR MEDIA. YOUR LIBRARY. YOUR CONTROL.

**A modern media downloading and management platform.**

Discover · Analyze · Download · Organize

<br/>

![React](https://img.shields.io/badge/React-2025-blue?logo=react)
![TypeScript](https://img.shields.io/badge/TypeScript-Powered-blue?logo=typescript)
![Python](https://img.shields.io/badge/Python-Backend-yellow?logo=python)
![FastAPI](https://img.shields.io/badge/FastAPI-API-009688?logo=fastapi)
![Supabase](https://img.shields.io/badge/Supabase-Database-3ECF8E?logo=supabase)
![Docker](https://img.shields.io/badge/Docker-Containerized-2496ED?logo=docker)

<br/>

**A unified workspace for your media.**

</div>

---

## ✨ About MediaDock

MediaDock is a full-stack media downloading and management platform designed to bring media extraction, downloading, and organization into one intuitive interface.

Powered by a modern web frontend and a dedicated media-processing backend, MediaDock provides a streamlined experience for analyzing media URLs, selecting formats, managing download queues, and organizing downloaded content.

---

## 🚀 Features

<table>
<tr>
<td width="50%" valign="top">

### 🔍 Media Intelligence

Analyze supported media URLs and retrieve:

- Media information
- Thumbnails and previews
- Available formats
- Audio and video quality
- Media metadata

</td>
<td width="50%" valign="top">

### 📥 Smart Downloads

A flexible downloading experience featuring:

- Multiple video resolutions
- Audio extraction
- Format selection
- Download progress monitoring
- Pause and resume controls

</td>
</tr>

<tr>
<td width="50%" valign="top">

### 📚 Media Library

Keep your downloaded content organized.

- Personal media collection
- Download history
- Media categorization
- File information
- Organized storage

</td>
<td width="50%" valign="top">

### 📊 Dashboard & Analytics

Monitor your media activity.

- Download statistics
- Activity overview
- Storage tracking
- Download history
- Queue monitoring

</td>
</tr>

<tr>
<td width="50%" valign="top">

### 🔐 User Management

Flexible access and account management.

- Guest sessions
- Authenticated accounts
- User-specific data
- Session isolation

</td>
<td width="50%" valign="top">

### 💻 Device Integration

Designed for convenient media access.

- Browser-based downloads
- Device folder selection
- Responsive interface
- Multiple device support

</td>
</tr>
</table>

---

## 🛠️ Technology Stack

MediaDock combines modern frontend engineering, backend development, media processing, and cloud infrastructure.

### Frontend

| Technology | Role |
|:---|:---|
| React 19 | User interface |
| TypeScript | Application logic |
| Vite | Build tooling |
| TanStack | Routing and application state |
| Tailwind CSS | UI styling |
| Recharts | Data visualization |
| Motion | Interface animations |

### Backend

| Technology | Role |
|:---|:---|
| Python 3.13 | Backend runtime |
| FastAPI | REST API framework |
| SQLAlchemy | Database ORM |
| Pydantic | Data validation |
| Uvicorn | Application server |
| Alembic | Database migrations |

### Media Processing

| Technology | Role |
|:---|:---|
| yt-dlp | Media extraction and downloading |
| FFmpeg | Audio/video processing |

### Database & Infrastructure

| Technology | Role |
|:---|:---|
| Supabase | Authentication and database |
| PostgreSQL | Relational data storage |
| Docker | Containerization |
| Nginx | Web serving and reverse proxy |
| Cloudflare | Frontend delivery |
| Fly.io | Backend infrastructure |
| Git & GitHub | Version control |

---

## 🏗️ System Architecture

MediaDock follows a distributed full-stack architecture with independently managed frontend, backend, and data services.

```mermaid
flowchart TB

    USER(["👤 USER"])

    subgraph CLIENT["CLIENT LAYER"]
        WEB["🌐 Web Application"]
        UI["React + TypeScript"]
        MOBILE["📱 Mobile / Browser Experience"]
    end

    subgraph BACKEND["APPLICATION LAYER"]
        API["⚡ FastAPI Backend"]
        AUTH["🔐 Authentication"]
        ENGINE["⚙️ Media Processing Engine"]
        QUEUE["📥 Download Manager"]
    end

    subgraph DATA["DATA LAYER"]
        DB[("🗄️ PostgreSQL")]
        STORAGE[("📁 Media Storage")]
        SUPA["Supabase Services"]
    end

    MEDIA["🎞️ External Media Sources"]

    USER --> WEB
    USER --> MOBILE

    WEB --> UI
    MOBILE --> UI

    UI <-->|HTTPS| API

    API --> AUTH
    API --> ENGINE
    API --> QUEUE

    AUTH <--> SUPA
    QUEUE <--> DB
    API <--> DB

    ENGINE <--> MEDIA
    ENGINE --> STORAGE

    API --> UI
```

### Architecture Overview

| Layer | Responsibility |
|:---|:---|
| Client | User interaction and application interface |
| Application | API operations, authentication and download management |
| Media Engine | Media extraction and processing |
| Data | Persistent application data and media storage |
| Infrastructure | Hosting, delivery and containerization |

---

## 🔄 How MediaDock Works

```mermaid
flowchart LR

    A(["🔗 Submit URL"])
    B["🔍 Analyze Media"]
    C["🎞️ Select Format"]
    D["📥 Start Download"]
    E["⚙️ Process Media"]
    F["📚 Organize Media"]
    G(["💻 Access Your Media"])

    A --> B --> C --> D --> E --> F --> G
```

A straightforward workflow that takes users from a media URL to an organized media collection.

---

## 🎯 Platform Capabilities

| Capability | Description |
|:---|:---|
| Media Analysis | Extract media information and available formats |
| Video Downloading | Download supported video formats and resolutions |
| Audio Extraction | Extract and convert supported audio formats |
| Queue Management | Monitor and manage download operations |
| Media Organization | Maintain a structured media library |
| Analytics | Visualize download activity |
| Authentication | Support guest and authenticated sessions |
| Device Integration | Transfer completed media to supported devices |

---

## 🌐 Application

<div align="center">

### Experience MediaDock

**Your media management workspace, accessible through a modern interface.**

</div>

---

## 🧩 Engineering Philosophy

MediaDock is built around three architectural principles:

**Separation of Concerns**

Frontend, backend, media processing, and data management operate as distinct architectural components.

**Scalability**

A modular application architecture allows individual components to evolve independently.

**User Experience**

Powerful backend functionality is presented through an intuitive and accessible interface.

---

<div align="center">

# 🎬 MediaDock

### One Platform. Multiple Possibilities.

**Built with curiosity, engineering, and innovation.**

</div>
