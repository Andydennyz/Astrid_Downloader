from __future__ import annotations

import ipaddress
import json
import logging
import math
import re
import shutil
import socket
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import unquote, urljoin, urlsplit
from uuid import uuid4

import httpx
from fastapi import (
    APIRouter,
    Depends,
    File,
    Form,
    Header,
    HTTPException,
    Query,
    Request,
    UploadFile,
    status,
)
from fastapi.responses import FileResponse, StreamingResponse
from sqlalchemy import case, delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.datastructures import UploadFile as StarletteUploadFile
from starlette.formparsers import MultiPartException

from app.core.security import AuthUser, get_current_user_or_guest
from app.core.config import settings
from app.database.connection import get_db
from app.database.models import DownloadJob, HistoryItem, LibraryItem, User
from app.repositories.user_repository import UserRepository
from app.schemas.media import DeviceSavedRequest, DownloadJobResponse, DownloadRequestSchema, FileOpenSessionRequest, MediaAnalyzeRequest, MediaInfoResponse, MediaPreviewRequest
from app.services.downloader import (
    queue_download_job,
    queue_video_thumbnail,
    stop_download_job,
)
from app.services.file_access import create_file_access_ticket, read_file_access_ticket
from app.services.media_preview_access import (
    create_media_preview_ticket,
    read_media_preview_ticket,
)
from app.services.media_analyzer import (
    MediaAnalysisError,
    analyze_media_url,
    detect_platform,
    resolve_media_preview,
)
from app.services.storage import (
    StorageError,
    resolve_destination,
    safe_filename,
    storage_disk_free_bytes,
    transcode_input_path,
    transcode_upload_path,
    hls_stream_path,
    hls_stream_root,
    hls_stream_size_bytes,
    user_storage_root,
    video_thumbnail_paths,
    video_thumbnail_source_path,
)

router = APIRouter(tags=["media"])
logger = logging.getLogger(__name__)

_MEDIA_CACHE: dict[tuple[str, str], dict] = {}
_VIDEO_TRANSCODE_RESOLUTIONS = {360, 480, 720, 1080}
_VIDEO_UPLOAD_EXTENSIONS = {
    "3gp",
    "avi",
    "gif",
    "m4v",
    "mkv",
    "mov",
    "mp4",
    "mpeg",
    "mpg",
    "ts",
    "webm",
}
_AUDIO_EXTRACTION_OUTPUTS = {
    "mp3": ("mp3", "MP3"),
    "aac": ("m4a", "AAC"),
    "wav": ("wav", "WAV"),
    "flac": ("flac", "FLAC"),
    "ogg": ("ogg", "OGG"),
}
_TRANSCODE_DISK_RESERVE_BYTES = 128 * 1024 * 1024
_TRANSCODE_UPLOAD_WRITE_BUFFER_BYTES = 4 * 1024 * 1024
_GUEST_MEDIA_DOMAINS = (
    "youtube.com",
    "youtu.be",
    "vimeo.com",
    "soundcloud.com",
    "twitch.tv",
    "bandcamp.com",
    "facebook.com",
    "fb.watch",
    "instagram.com",
    "instagr.am",
    "pinterest.com",
    "pin.it",
    "tiktok.com",
    "twitter.com",
    "x.com",
    "reddit.com",
    "redd.it",
    "dailymotion.com",
    "dai.ly",
)


def _validate_public_stream_host(url: str) -> None:
    parsed = urlsplit(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        raise ValueError("Invalid media stream URL.")
    try:
        try:
            addresses = {ipaddress.ip_address(parsed.hostname)}
        except ValueError:
            addresses = {
                ipaddress.ip_address(result[4][0])
                for result in socket.getaddrinfo(
                    parsed.hostname,
                    parsed.port or (443 if parsed.scheme == "https" else 80),
                    type=socket.SOCK_STREAM,
                )
            }
    except (OSError, ValueError) as exc:
        raise ValueError("Could not resolve the media host.") from exc
    if not addresses or any(not address.is_global for address in addresses):
        raise ValueError("Media previews cannot access private network hosts.")


async def _open_public_stream(
    client: httpx.AsyncClient,
    url: str,
    headers: dict[str, str],
) -> httpx.Response:
    for _ in range(6):
        _validate_public_stream_host(url)
        upstream = await client.send(
            client.build_request("GET", url, headers=headers),
            stream=True,
        )
        if upstream.status_code not in {301, 302, 303, 307, 308}:
            return upstream
        location = upstream.headers.get("location")
        await upstream.aclose()
        if not location:
            return upstream
        url = urljoin(url, location)
    raise httpx.TooManyRedirects("Media host redirected too many times.")


def _validate_guest_media_url(current_user: AuthUser, url: str) -> None:
    if current_user.role != "guest":
        return

    try:
        parsed = urlsplit(url)
        hostname = (parsed.hostname or "").rstrip(".").lower()
        port = parsed.port
    except ValueError:
        hostname = ""
        port = None
        parsed = None
    is_supported = any(
        hostname == domain or hostname.endswith(f".{domain}")
        for domain in _GUEST_MEDIA_DOMAINS
    )
    if (
        parsed is None
        or parsed.scheme not in {"http", "https"}
        or (port is not None and port not in {80, 443})
        or not is_supported
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                "Guest downloads support public YouTube, Vimeo, SoundCloud, Twitch, "
                "Bandcamp, Facebook, Instagram, Pinterest, TikTok, X, Reddit, and "
                "Dailymotion links. Sign in to use other supported sites."
            ),
        )


def _download_selection(job: DownloadJob) -> dict:
    if job.selection_json:
        try:
            selection = json.loads(job.selection_json)
        except json.JSONDecodeError:
            return {}
        return selection if isinstance(selection, dict) else {}
    return {}


def _remove_transcode_upload_paths(user_id: str, job_id: str, extension: str) -> None:
    try:
        paths = (
            transcode_input_path(user_id, job_id, extension),
            transcode_upload_path(user_id, job_id),
        )
    except StorageError:
        logger.warning("Transcode upload path is invalid: %s", job_id)
        return
    for path in paths:
        try:
            path.unlink(missing_ok=True)
        except OSError:
            logger.exception("Could not remove transcode input for job %s", job_id)


def _remove_transcode_upload(job: DownloadJob) -> None:
    selection = _download_selection(job)
    if selection.get("operation") not in {
        "video-transcode",
        "video-compression",
        "audio-extraction",
        "gif-conversion",
        "hls-streaming",
    }:
        return
    if (
        selection.get("operation") == "hls-streaming"
        and selection.get("sourceMode") != "uploaded"
    ):
        return
    extension = selection.get("inputExtension")
    if not isinstance(extension, str):
        logger.warning("Transcode upload has no stored input extension: %s", job.id)
        return
    _remove_transcode_upload_paths(job.user_id, job.id, extension)


def _serialize_download(job: DownloadJob) -> dict:
    selection = _download_selection(job)

    request = {
        "sourceUrl": job.source_url,
        "title": job.title,
        "creator": job.creator,
        "thumbnailUrl": job.thumbnail_url or "",
        "durationSec": job.duration_sec,
        "destination": job.destination,
        "filename": job.filename,
        "selection": selection,
    }
    return {
        "id": job.id,
        "request": request,
        "kind": job.kind,
        "extension": job.extension,
        "qualityLabel": job.quality_label,
        "priority": job.priority,
        "status": job.status,
        "progress": float(job.progress),
        "downloadedBytes": int(job.downloaded_bytes),
        "totalBytes": job.total_bytes,
        "speedBps": job.speed_bps,
        "etaSec": job.eta_sec,
        "filePath": (
            None
            if selection.get("operation") == "hls-streaming"
            else job.file_path
        ),
        "error": job.error,
        "createdAt": job.created_at.isoformat(),
        "completedAt": job.completed_at.isoformat() if job.completed_at else None,
    }


def _serialize_library(item: LibraryItem) -> dict:
    video_thumbnails: list[dict[str, int | str]] = []
    if item.kind == "video" and item.thumbnail_generation_status == "ready":
        try:
            for index, path in enumerate(
                video_thumbnail_paths(item.user_id, item.id)
            ):
                if not path.is_file():
                    continue
                _resolve_managed_path(str(path), item.user_id, strict=True)
                ticket = create_file_access_ticket(item.user_id, str(path))
                video_thumbnails.append(
                    {
                        "ticket": ticket,
                        "timeSec": int(
                            round(item.duration_sec * (0.25, 0.5, 0.75)[index])
                        ),
                    }
                )
        except (OSError, RuntimeError, StorageError, ValueError):
            logger.exception(
                "Could not create video thumbnail access tickets",
                extra={
                    "event": "video.thumbnails.ticket_failed",
                    "library_id": item.id,
                },
            )
            video_thumbnails.clear()

    thumbnail_url = item.thumbnail_url or ""
    if len(video_thumbnails) == 3:
        thumbnail_url = (
            f"/files/thumbnails/{video_thumbnails[1]['ticket']}"
        )
    return {
        "id": item.id,
        "kind": item.kind,
        "filename": item.filename,
        "title": item.title,
        "creator": item.creator,
        "thumbnailUrl": thumbnail_url,
        "videoThumbnails": video_thumbnails,
        "thumbnailGenerationStatus": item.thumbnail_generation_status,
        "extension": item.extension,
        "qualityLabel": item.quality_label,
        "height": None,
        "audioBitrateKbps": None,
        "durationSec": item.duration_sec,
        "sizeBytes": item.size_bytes,
        "downloadedAt": item.downloaded_at.isoformat(),
        "filePath": item.file_path or None,
        "sourceUrl": item.source_url,
        "platform": "other",
    }


def _serialize_history(
    item: HistoryItem,
    library_item: LibraryItem | None = None,
) -> dict:
    return {
        "id": item.id,
        "title": item.title,
        "creator": item.creator,
        "thumbnailUrl": item.thumbnail_url or "",
        "sourceUrl": item.source_url,
        "platform": "other",
        "kind": item.kind,
        "status": item.status,
        "durationSec": item.duration_sec,
        "extension": item.extension,
        "qualityLabel": item.quality_label,
        "sizeBytes": item.size_bytes,
        "filePath": item.file_path,
        "libraryId": library_item.id if library_item is not None else None,
        "filename": library_item.filename if library_item is not None else None,
        "error": item.error,
        "timestamp": item.timestamp.isoformat(),
    }


@router.get("/media/validate")
async def validate_media_url(url: str = Query(..., min_length=1)) -> dict:
    try:
        MediaAnalyzeRequest(url=url)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc
    return {"valid": True, "platform": detect_platform(url)}


@router.post("/media/analyze", response_model=MediaInfoResponse)
async def analyze_media(payload: MediaAnalyzeRequest, current_user: AuthUser = Depends(get_current_user_or_guest)) -> MediaInfoResponse:
    _validate_guest_media_url(current_user, payload.url)
    try:
        data = analyze_media_url(payload.url)
    except MediaAnalysisError as exc:
        raise HTTPException(status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=str(exc)) from exc
    _MEDIA_CACHE[(current_user.user_id, str(data["id"]))] = data
    return MediaInfoResponse(**data)


@router.post("/media/{media_id}/preview")
async def create_media_preview(
    media_id: str,
    payload: MediaPreviewRequest,
    current_user: AuthUser = Depends(get_current_user_or_guest),
) -> dict:
    data = _MEDIA_CACHE.get((current_user.user_id, media_id))
    if data is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Media was not analyzed yet.",
        )
    if detect_platform(data["sourceUrl"]) == "other":
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=(
                "Only supported platform pages can be streamed through the backend. "
                "Direct media URLs can be played directly in the app."
            ),
        )
    try:
        preview = resolve_media_preview(data["sourceUrl"], payload.kind)
    except MediaAnalysisError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc
    ticket = create_media_preview_ticket(
        preview["url"],
        preview["headers"],
        preview["mimeType"],
    )
    return {
        "ticket": ticket,
        "title": data["title"],
        "element": payload.kind,
        "isHls": False,
    }


@router.get("/media/preview-stream/{ticket}", include_in_schema=False)
async def stream_media_preview(ticket: str, request: Request) -> StreamingResponse:
    try:
        stream_url, upstream_headers, mime_type = read_media_preview_ticket(ticket)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Media preview expired. Open the preview again.",
        ) from exc

    range_header = request.headers.get("range")
    if range_header:
        if len(range_header) > 128 or not re.fullmatch(r"bytes=\d*-\d*", range_header):
            raise HTTPException(
                status_code=status.HTTP_416_REQUESTED_RANGE_NOT_SATISFIABLE,
                detail="Only a single byte range can be previewed.",
            )
        upstream_headers["range"] = range_header
    client = httpx.AsyncClient(
        timeout=httpx.Timeout(connect=20, read=None, write=20, pool=10),
        trust_env=False,
    )
    try:
        upstream = await _open_public_stream(client, stream_url, upstream_headers)
    except (httpx.HTTPError, ValueError) as exc:
        await client.aclose()
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail="The media host could not start the preview stream.",
        ) from exc

    if upstream.status_code not in {200, 206}:
        await upstream.aclose()
        await client.aclose()
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"The media host returned HTTP {upstream.status_code}.",
        )

    response_headers = {
        "Content-Type": mime_type,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
    }
    for header in (
        "accept-ranges",
        "content-length",
        "content-range",
        "content-encoding",
    ):
        if header in upstream.headers:
            response_headers[header.title()] = upstream.headers[header]

    async def stream_body():
        try:
            async for chunk in upstream.aiter_raw():
                yield chunk
        finally:
            await upstream.aclose()
            await client.aclose()

    return StreamingResponse(
        stream_body(),
        status_code=upstream.status_code,
        headers=response_headers,
    )


@router.get("/media/{media_id}/formats")
async def get_media_formats(media_id: str, current_user: AuthUser = Depends(get_current_user_or_guest)) -> list[dict]:
    data = _MEDIA_CACHE.get((current_user.user_id, media_id))
    if data is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Media was not analyzed yet.")
    return data.get("formats", [])


@router.get("/downloads")
async def list_downloads(current_user: AuthUser = Depends(get_current_user_or_guest), db: AsyncSession = Depends(get_db)) -> list[dict]:
    result = await db.execute(
        select(DownloadJob).where(DownloadJob.user_id == current_user.user_id).order_by(DownloadJob.created_at.desc())
    )
    return [_serialize_download(job) for job in result.scalars().all()]


async def _create_uploaded_media_job(
    request: Request,
    current_user: AuthUser,
    db: AsyncSession,
    *,
    selection: dict,
    kind: str,
    output_extension: str,
    quality_label: str,
) -> DownloadJobResponse:
    multipart_file: StarletteUploadFile | None = None
    if request.headers.get("content-type", "").lower().startswith("multipart/form-data"):
        try:
            form = await request.form(max_files=1, max_fields=0)
        except (MultiPartException, ValueError) as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="The video upload form is invalid.",
            ) from exc
        uploaded_file = form.get("file")
        if not isinstance(uploaded_file, StarletteUploadFile):
            await form.close()
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Choose a video file to upload.",
            )
        multipart_file = uploaded_file
        content_length = uploaded_file.size
        encoded_filename = request.headers.get("x-mediadock-filename", "")
        original_filename = uploaded_file.filename or unquote(
            encoded_filename, errors="replace"
        )
    else:
        content_length_header = request.headers.get("content-length")
        try:
            content_length = int(content_length_header or "")
        except ValueError as exc:
            raise HTTPException(
                status_code=status.HTTP_411_LENGTH_REQUIRED,
                detail="A valid Content-Length header is required for video uploads.",
            ) from exc
        encoded_filename = request.headers.get("x-mediadock-filename", "")
        original_filename = unquote(encoded_filename, errors="replace")

    async def close_multipart_file() -> None:
        if multipart_file is not None:
            await multipart_file.close()

    if content_length is None:
        await close_multipart_file()
        raise HTTPException(
            status_code=status.HTTP_411_LENGTH_REQUIRED,
            detail="The uploaded video size could not be determined.",
        )
    if content_length <= 0:
        await close_multipart_file()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Choose a non-empty video file.",
        )
    if content_length > settings.max_video_upload_bytes:
        await close_multipart_file()
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=(
                f"The video exceeds the "
                f"{settings.max_video_upload_bytes // 1_000_000} MB upload limit."
            ),
        )

    if not original_filename:
        await close_multipart_file()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The uploaded video filename is missing.",
        )
    extension = Path(original_filename).suffix.lower().lstrip(".")
    if extension not in _VIDEO_UPLOAD_EXTENSIONS:
        encoded_filename = request.headers.get("x-mediadock-filename", "")
        header_filename = unquote(encoded_filename, errors="replace")
        header_extension = Path(header_filename).suffix.lower().lstrip(".")
        if header_extension in _VIDEO_UPLOAD_EXTENSIONS:
            original_filename = header_filename
            extension = header_extension
        else:
            await close_multipart_file()
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail="Upload a supported video file such as MP4, MOV, MKV, or WebM.",
            )

    try:
        free_bytes = storage_disk_free_bytes()
    except OSError as exc:
        await close_multipart_file()
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail="The backend could not check available upload storage.",
        ) from exc
    if free_bytes < (content_length * 2) + _TRANSCODE_DISK_RESERVE_BYTES:
        await close_multipart_file()
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail=(
                "The backend does not have enough free storage for the upload "
                "and its converted output."
            ),
        )

    user_repo = UserRepository(db)
    try:
        await user_repo.get_or_create(
            current_user.user_id,
            current_user.email,
            touch_guest_session=current_user.role == "guest",
        )
    except Exception:
        await close_multipart_file()
        raise
    job_id = str(uuid4())
    input_path = transcode_input_path(current_user.user_id, job_id, extension)
    upload_path = transcode_upload_path(current_user.user_id, job_id)
    try:
        upload_path.parent.mkdir(parents=True, exist_ok=True)
        received_bytes = 0
        write_buffer = bytearray()
        with upload_path.open("wb") as output_file:
            if multipart_file is not None:
                async def multipart_chunks():
                    while chunk := await multipart_file.read(
                        _TRANSCODE_UPLOAD_WRITE_BUFFER_BYTES
                    ):
                        yield chunk

                chunks = multipart_chunks()
            else:
                chunks = request.stream()
            async for chunk in chunks:
                received_bytes += len(chunk)
                if received_bytes > settings.max_video_upload_bytes:
                    raise HTTPException(
                        status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                        detail=(
                            f"The video exceeds the "
                            f"{settings.max_video_upload_bytes // 1_000_000} MB upload limit."
                        ),
                    )
                write_buffer.extend(chunk)
                if len(write_buffer) >= _TRANSCODE_UPLOAD_WRITE_BUFFER_BYTES:
                    output_file.write(write_buffer)
                    write_buffer.clear()
            if write_buffer:
                output_file.write(write_buffer)
        if received_bytes != content_length:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="The uploaded video size did not match Content-Length.",
            )
        upload_path.replace(input_path)
    except HTTPException:
        _remove_transcode_upload_paths(current_user.user_id, job_id, extension)
        raise
    except OSError as exc:
        _remove_transcode_upload_paths(current_user.user_id, job_id, extension)
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail="The backend could not store the uploaded video.",
        ) from exc
    except BaseException:
        _remove_transcode_upload_paths(current_user.user_id, job_id, extension)
        raise
    finally:
        await close_multipart_file()

    title = safe_filename(original_filename, "uploaded-video")
    job_selection = {**selection, "inputExtension": extension}
    job = DownloadJob(
        id=job_id,
        user_id=current_user.user_id,
        source_url="",
        title=title,
        creator="Uploaded video",
        thumbnail_url=None,
        duration_sec=0,
        kind=kind,
        extension=output_extension,
        quality_label=quality_label,
        priority="normal",
        destination=".",
        filename=title,
        selection_json=json.dumps(job_selection, separators=(",", ":")),
        status="queued",
        progress=0.0,
        downloaded_bytes=0,
        total_bytes=None,
        speed_bps=None,
        eta_sec=None,
        file_path=None,
        error=None,
        created_at=datetime.now(timezone.utc),
        completed_at=None,
    )
    try:
        db.add(job)
        await db.commit()
        await db.refresh(job)
    except Exception:
        await db.rollback()
        _remove_transcode_upload(job)
        raise
    await queue_download_job(job.id)
    return DownloadJobResponse(**_serialize_download(job))


@router.post("/transcodes", response_model=DownloadJobResponse)
async def upload_video_transcode(
    request: Request,
    current_user: AuthUser = Depends(get_current_user_or_guest),
    db: AsyncSession = Depends(get_db),
) -> DownloadJobResponse:
    try:
        target_height = int(request.headers.get("x-mediadock-target-height", ""))
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Choose a supported output resolution.",
        ) from exc
    if target_height not in _VIDEO_TRANSCODE_RESOLUTIONS:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Choose 1080p, 720p, 480p, or 360p.",
        )
    return await _create_uploaded_media_job(
        request,
        current_user,
        db,
        selection={
            "mode": "video",
            "videoQuality": f"{target_height}p",
            "audioFormat": "best",
            "container": "mp4",
            "operation": "video-transcode",
            "targetHeight": target_height,
        },
        kind="video",
        output_extension="mp4",
        quality_label=f"{target_height}p",
    )


@router.post("/compressions", response_model=DownloadJobResponse)
async def upload_video_compression(
    request: Request,
    current_user: AuthUser = Depends(get_current_user_or_guest),
    db: AsyncSession = Depends(get_db),
) -> DownloadJobResponse:
    return await _create_uploaded_media_job(
        request,
        current_user,
        db,
        selection={
            "mode": "video",
            "videoQuality": "best",
            "audioFormat": "best",
            "container": "mp4",
            "operation": "video-compression",
        },
        kind="video",
        output_extension="mp4",
        quality_label="CRF 28",
    )


@router.post("/audio-extractions", response_model=DownloadJobResponse)
async def upload_audio_extraction(
    request: Request,
    current_user: AuthUser = Depends(get_current_user_or_guest),
    db: AsyncSession = Depends(get_db),
) -> DownloadJobResponse:
    output_format = request.headers.get("x-mediadock-audio-format", "").lower()
    output = _AUDIO_EXTRACTION_OUTPUTS.get(output_format)
    if output is None:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Choose MP3, AAC, WAV, FLAC, or OGG audio output.",
        )
    output_extension, quality_label = output
    return await _create_uploaded_media_job(
        request,
        current_user,
        db,
        selection={
            "mode": "audio",
            "videoQuality": "best",
            "audioFormat": "best",
            "container": "mp4",
            "operation": "audio-extraction",
            "outputFormat": output_format,
        },
        kind="audio",
        output_extension=output_extension,
        quality_label=quality_label,
    )


async def _find_reusable_hls_job(
    db: AsyncSession, user_id: str, library_id: str
) -> DownloadJob | None:
    result = await db.execute(
        select(DownloadJob)
        .where(DownloadJob.user_id == user_id)
        .order_by(DownloadJob.created_at.desc())
        .limit(200)
    )
    for job in result.scalars():
        selection = _download_selection(job)
        if (
            selection.get("operation") != "hls-streaming"
            or selection.get("sourceLibraryId") != library_id
        ):
            continue
        if job.status in {"queued", "downloading", "processing", "paused"}:
            return job
        if job.status == "completed":
            try:
                manifest_path = hls_stream_path(user_id, library_id) / "master.m3u8"
            except StorageError:
                continue
            if manifest_path.is_file():
                return job
    return None


async def _queue_hls_job(
    item: LibraryItem,
    current_user: AuthUser,
    db: AsyncSession,
    *,
    source_mode: str,
    input_extension: str,
    source_path: Path | None = None,
    job_id: str | None = None,
) -> DownloadJobResponse:
    identifier = job_id or str(uuid4())
    job = DownloadJob(
        id=identifier,
        user_id=current_user.user_id,
        source_url=item.source_url,
        title=item.title,
        creator=item.creator,
        thumbnail_url=item.thumbnail_url,
        duration_sec=item.duration_sec,
        kind="video",
        extension="m3u8",
        quality_label="Adaptive HLS",
        priority="normal",
        destination=".",
        filename=item.filename,
        selection_json=json.dumps(
            {
                "mode": "video",
                "videoQuality": "best",
                "audioFormat": "best",
                "container": "mp4",
                "operation": "hls-streaming",
                "sourceLibraryId": item.id,
                "sourceMode": source_mode,
                "inputExtension": input_extension,
            },
            separators=(",", ":"),
        ),
        status="queued",
        progress=0.0,
        downloaded_bytes=0,
        total_bytes=None,
        speed_bps=None,
        eta_sec=None,
        file_path=str(source_path) if source_path is not None else None,
        error=None,
        created_at=datetime.now(timezone.utc),
        completed_at=None,
    )
    try:
        db.add(job)
        await db.commit()
        await db.refresh(job)
    except Exception:
        await db.rollback()
        if source_mode == "uploaded":
            _remove_transcode_upload(job)
        raise
    await queue_download_job(job.id)
    return DownloadJobResponse(**_serialize_download(job))


@router.post("/device-media/hls", response_model=DownloadJobResponse)
async def upload_device_media_hls_source(
    file: UploadFile = File(...),
    filename: str = Query(...),
    title: str = Query(...),
    creator: str = Query(...),
    duration_sec: int = Query(..., alias="durationSec"),
    current_user: AuthUser = Depends(get_current_user_or_guest),
    db: AsyncSession = Depends(get_db),
) -> DownloadJobResponse:
    normalized_filename = Path(filename.replace("\\", "/")).name
    extension = Path(normalized_filename).suffix.lower().lstrip(".")
    if extension not in _VIDEO_UPLOAD_EXTENSIONS:
        await file.close()
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Upload a supported video file such as MP4, MOV, MKV, or WebM.",
        )
    if duration_sec < 0:
        await file.close()
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Video duration cannot be negative.",
        )

    upload_size = file.size
    if upload_size is None or upload_size <= 0:
        await file.close()
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Choose a non-empty video file.",
        )
    if upload_size > settings.max_video_upload_bytes:
        await file.close()
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=(
                f"The video exceeds the "
                f"{settings.max_video_upload_bytes // 1_000_000} MB upload limit."
            ),
        )

    try:
        free_bytes = storage_disk_free_bytes()
    except OSError as exc:
        await file.close()
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail="The backend could not check available upload storage.",
        ) from exc
    if free_bytes < (upload_size * 5) + _TRANSCODE_DISK_RESERVE_BYTES:
        await file.close()
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail="The backend does not have enough free storage for HLS encoding.",
        )

    try:
        await UserRepository(db).get_or_create(
            current_user.user_id,
            current_user.email,
            touch_guest_session=current_user.role == "guest",
        )
    except Exception:
        await file.close()
        raise

    job_id = str(uuid4())
    library_id = f"lib_device_{uuid4().hex}"
    upload_path = transcode_upload_path(current_user.user_id, job_id)
    input_path = transcode_input_path(current_user.user_id, job_id, extension)
    try:
        upload_path.parent.mkdir(parents=True, exist_ok=True)
        received_bytes = 0
        with upload_path.open("wb") as output_file:
            while chunk := await file.read(_TRANSCODE_UPLOAD_WRITE_BUFFER_BYTES):
                received_bytes += len(chunk)
                if received_bytes > settings.max_video_upload_bytes:
                    raise HTTPException(
                        status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                        detail="The video exceeds the configured upload limit.",
                    )
                output_file.write(chunk)
        if received_bytes != upload_size:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="The uploaded video size did not match its reported size.",
            )
        upload_path.replace(input_path)
    except HTTPException:
        _remove_transcode_upload_paths(current_user.user_id, job_id, extension)
        raise
    except OSError as exc:
        _remove_transcode_upload_paths(current_user.user_id, job_id, extension)
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail="The backend could not store the uploaded video.",
        ) from exc
    except BaseException:
        _remove_transcode_upload_paths(current_user.user_id, job_id, extension)
        raise
    finally:
        await file.close()

    safe_title = safe_filename(title, normalized_filename)
    safe_filename_base = safe_filename(normalized_filename, "device-video")
    safe_creator = creator.strip()[:255] or "On this device"
    item = LibraryItem(
        id=library_id,
        user_id=current_user.user_id,
        title=safe_title,
        creator=safe_creator,
        filename=f"{safe_filename_base}.{extension}",
        source_url="",
        thumbnail_url=None,
        file_path="",
        kind="video",
        extension=extension,
        quality_label="Device video",
        size_bytes=upload_size,
        duration_sec=duration_sec,
    )
    db.add(item)
    return await _queue_hls_job(
        item,
        current_user,
        db,
        source_mode="uploaded",
        input_extension=extension,
        job_id=job_id,
    )


@router.post("/library/{library_id}/hls", response_model=DownloadJobResponse)
async def prepare_library_hls(
    library_id: str,
    current_user: AuthUser = Depends(get_current_user_or_guest),
    db: AsyncSession = Depends(get_db),
) -> DownloadJobResponse:
    item = await db.scalar(
        select(LibraryItem).where(
            LibraryItem.id == library_id,
            LibraryItem.user_id == current_user.user_id,
            LibraryItem.kind == "video",
        )
    )
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Video library item not found.",
        )
    existing_job = await _find_reusable_hls_job(db, current_user.user_id, item.id)
    if existing_job is not None:
        return DownloadJobResponse(**_serialize_download(existing_job))
    if not item.file_path:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This video is only on your device. Upload it to prepare HLS streaming.",
        )
    source_path = await _resolve_owned_media_file(
        item.file_path, current_user.user_id, db
    )
    extension = Path(item.filename.replace("\\", "/")).suffix.lower().lstrip(".")
    if extension not in _VIDEO_UPLOAD_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="This library video format cannot be streamed with HLS.",
        )
    return await _queue_hls_job(
        item,
        current_user,
        db,
        source_mode="library",
        input_extension=extension,
        source_path=source_path,
    )


@router.post("/library/{library_id}/hls-upload", response_model=DownloadJobResponse)
async def upload_library_hls_source(
    library_id: str,
    file: UploadFile = File(...),
    current_user: AuthUser = Depends(get_current_user_or_guest),
    db: AsyncSession = Depends(get_db),
) -> DownloadJobResponse:
    item = await db.scalar(
        select(LibraryItem).where(
            LibraryItem.id == library_id,
            LibraryItem.user_id == current_user.user_id,
            LibraryItem.kind == "video",
        )
    )
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Video library item not found.",
        )
    existing_job = await _find_reusable_hls_job(db, current_user.user_id, item.id)
    if existing_job is not None:
        await file.close()
        return DownloadJobResponse(**_serialize_download(existing_job))
    if item.file_path:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="This video is already stored on the backend; request its HLS stream directly.",
        )
    upload_size = file.size
    if upload_size is None or upload_size <= 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Choose a non-empty video file.",
        )
    if item.size_bytes > 0 and upload_size != item.size_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The uploaded file size does not match this library video.",
        )
    if upload_size > settings.max_video_upload_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=(
                f"The video exceeds the "
                f"{settings.max_video_upload_bytes // 1_000_000} MB upload limit."
            ),
        )
    extension = Path(item.filename.replace("\\", "/")).suffix.lower().lstrip(".")
    uploaded_extension = Path(file.filename or "").suffix.lower().lstrip(".")
    if (
        extension not in _VIDEO_UPLOAD_EXTENSIONS
        or uploaded_extension != extension
    ):
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="This library video format cannot be streamed with HLS.",
        )
    try:
        free_bytes = storage_disk_free_bytes()
    except OSError as exc:
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail="The backend could not check available upload storage.",
        ) from exc
    if free_bytes < (upload_size * 5) + _TRANSCODE_DISK_RESERVE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail="The backend does not have enough free storage for HLS encoding.",
        )

    job_id = str(uuid4())
    upload_path = transcode_upload_path(current_user.user_id, job_id)
    input_path = transcode_input_path(current_user.user_id, job_id, extension)
    received_bytes = 0
    try:
        upload_path.parent.mkdir(parents=True, exist_ok=True)
        with upload_path.open("wb") as output_file:
            while chunk := await file.read(_TRANSCODE_UPLOAD_WRITE_BUFFER_BYTES):
                received_bytes += len(chunk)
                if received_bytes > settings.max_video_upload_bytes:
                    raise HTTPException(
                        status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                        detail="The video exceeds the configured upload limit.",
                    )
                output_file.write(chunk)
        if received_bytes != upload_size:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="The uploaded video size did not match its reported size.",
            )
        upload_path.replace(input_path)
    except HTTPException:
        _remove_transcode_upload_paths(current_user.user_id, job_id, extension)
        raise
    except OSError as exc:
        _remove_transcode_upload_paths(current_user.user_id, job_id, extension)
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail="The backend could not store the uploaded video.",
        ) from exc
    except BaseException:
        _remove_transcode_upload_paths(current_user.user_id, job_id, extension)
        raise
    finally:
        await file.close()

    return await _queue_hls_job(
        item,
        current_user,
        db,
        source_mode="uploaded",
        input_extension=extension,
        job_id=job_id,
    )


@router.post("/library/{library_id}/hls-session")
async def create_library_hls_session(
    library_id: str,
    current_user: AuthUser = Depends(get_current_user_or_guest),
    db: AsyncSession = Depends(get_db),
) -> dict[str, str]:
    item = await db.scalar(
        select(LibraryItem).where(
            LibraryItem.id == library_id,
            LibraryItem.user_id == current_user.user_id,
            LibraryItem.kind == "video",
        )
    )
    if item is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Video library item not found.",
        )
    job = await _find_reusable_hls_job(db, current_user.user_id, item.id)
    if job is None or job.status != "completed":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Prepare this video's HLS stream before playing it.",
        )
    manifest_path = hls_stream_path(current_user.user_id, item.id) / "master.m3u8"
    if not manifest_path.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="The prepared HLS stream is no longer available.",
        )
    ticket = create_file_access_ticket(
        current_user.user_id,
        str(manifest_path),
        ttl_seconds=60 * 60,
    )
    return {"ticket": ticket, "title": item.title}


@router.get("/hls/{ticket}/{asset_path:path}", include_in_schema=False)
async def open_hls_asset(ticket: str, asset_path: str) -> FileResponse:
    try:
        user_id, raw_manifest_path, disposition = read_file_access_ticket(ticket)
        manifest_path = _resolve_managed_path(
            raw_manifest_path, user_id, strict=True
        )
        stream_root = hls_stream_path(
            user_id, manifest_path.parent.name
        )
        if (
            disposition != "inline"
            or manifest_path.name != "master.m3u8"
            or manifest_path.parent != stream_root
        ):
            raise ValueError("The HLS ticket does not reference a stream manifest.")
        file_path = (stream_root / asset_path).resolve(strict=True)
        file_path.relative_to(stream_root)
    except (OSError, RuntimeError, StorageError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="HLS stream asset not found.",
        ) from exc
    if not file_path.is_file() or file_path.suffix.lower() not in {".m3u8", ".ts"}:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="HLS stream asset not found.",
        )
    media_type = (
        "application/vnd.apple.mpegurl"
        if file_path.suffix.lower() == ".m3u8"
        else "video/mp2t"
    )
    return FileResponse(
        file_path,
        media_type=media_type,
        headers={
            "Cache-Control": "private, max-age=60",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
        },
    )


async def _create_uploaded_gif_job(
    file: UploadFile,
    current_user: AuthUser,
    db: AsyncSession,
    *,
    original_filename: str,
    title: str,
    creator: str,
    source_url: str,
    thumbnail_url: str | None,
    start_time_sec: float,
    clip_duration_sec: float,
    source_duration_sec: float,
    expected_size: int | None = None,
    source_library_id: str | None = None,
) -> DownloadJobResponse:
    if (
        not math.isfinite(start_time_sec)
        or not math.isfinite(clip_duration_sec)
        or not math.isfinite(source_duration_sec)
        or start_time_sec < 0
        or not 0.5 <= clip_duration_sec <= 10
        or source_duration_sec < 0
    ):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Choose a start time and a clip duration between 0.5 and 10 seconds.",
        )
    if (
        source_duration_sec > 0
        and start_time_sec + clip_duration_sec > source_duration_sec
    ):
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="The selected GIF segment extends beyond the video duration.",
        )

    upload_size = file.size
    if upload_size is None or upload_size <= 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Choose a non-empty video file.",
        )
    if expected_size is not None and expected_size > 0 and upload_size != expected_size:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The selected file size does not match this library video.",
        )
    if upload_size > settings.max_video_upload_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=(
                f"The video exceeds the "
                f"{settings.max_video_upload_bytes // 1_000_000} MB upload limit."
            ),
        )
    normalized_filename = Path(original_filename.replace("\\", "/")).name
    extension = Path(normalized_filename).suffix.lower().lstrip(".")
    if extension not in _VIDEO_UPLOAD_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="This library video format cannot be converted to a GIF.",
        )

    try:
        free_bytes = storage_disk_free_bytes()
    except OSError as exc:
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail="The backend could not check available upload storage.",
        ) from exc
    if free_bytes < (upload_size * 2) + _TRANSCODE_DISK_RESERVE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail="The backend does not have enough free storage for this video upload.",
        )

    job_id = str(uuid4())
    input_path = transcode_input_path(current_user.user_id, job_id, extension)
    upload_path = transcode_upload_path(current_user.user_id, job_id)
    received_bytes = 0
    try:
        upload_path.parent.mkdir(parents=True, exist_ok=True)
        with upload_path.open("wb") as output_file:
            while chunk := await file.read(_TRANSCODE_UPLOAD_WRITE_BUFFER_BYTES):
                received_bytes += len(chunk)
                if received_bytes > settings.max_video_upload_bytes:
                    raise HTTPException(
                        status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                        detail=(
                            f"The video exceeds the "
                            f"{settings.max_video_upload_bytes // 1_000_000} MB upload limit."
                        ),
                    )
                output_file.write(chunk)
        if received_bytes != upload_size:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="The uploaded video size did not match its reported size.",
            )
        upload_path.replace(input_path)
    except HTTPException:
        _remove_transcode_upload_paths(current_user.user_id, job_id, extension)
        raise
    except OSError as exc:
        _remove_transcode_upload_paths(current_user.user_id, job_id, extension)
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail="The backend could not store the uploaded video.",
        ) from exc
    except BaseException:
        _remove_transcode_upload_paths(current_user.user_id, job_id, extension)
        raise
    finally:
        await file.close()

    selection = {
        "mode": "video",
        "videoQuality": "GIF",
        "audioFormat": "best",
        "container": "gif",
        "operation": "gif-conversion",
        "startTimeSec": start_time_sec,
        "clipDurationSec": clip_duration_sec,
        "inputExtension": extension,
    }
    if source_library_id:
        selection["sourceLibraryId"] = source_library_id
    job = DownloadJob(
        id=job_id,
        user_id=current_user.user_id,
        source_url=source_url,
        title=title,
        creator=creator,
        thumbnail_url=thumbnail_url,
        duration_sec=round(clip_duration_sec),
        kind="video",
        extension="gif",
        quality_label="GIF · 12 fps · 480 px",
        priority="normal",
        destination=".",
        filename=safe_filename(normalized_filename, title),
        selection_json=json.dumps(selection, separators=(",", ":")),
        status="queued",
        progress=0.0,
        downloaded_bytes=0,
        total_bytes=None,
        speed_bps=None,
        eta_sec=None,
        file_path=None,
        error=None,
        created_at=datetime.now(timezone.utc),
        completed_at=None,
    )
    try:
        db.add(job)
        await db.commit()
        await db.refresh(job)
    except Exception:
        await db.rollback()
        _remove_transcode_upload_paths(current_user.user_id, job_id, extension)
        raise
    await queue_download_job(job.id)
    return DownloadJobResponse(**_serialize_download(job))


@router.post("/library/{library_id}/gifs", response_model=DownloadJobResponse)
async def create_library_gif(
    library_id: str,
    file: UploadFile = File(...),
    start_time_sec: float = Query(..., alias="startTimeSec"),
    clip_duration_sec: float = Query(..., alias="clipDurationSec"),
    current_user: AuthUser = Depends(get_current_user_or_guest),
    db: AsyncSession = Depends(get_db),
) -> DownloadJobResponse:
    item = await db.scalar(
        select(LibraryItem).where(
            LibraryItem.id == library_id,
            LibraryItem.user_id == current_user.user_id,
        )
    )
    if item is None or item.kind != "video":
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Video library item not found.",
        )
    return await _create_uploaded_gif_job(
        file,
        current_user,
        db,
        original_filename=item.filename,
        title=item.title,
        creator=item.creator,
        source_url=item.source_url,
        thumbnail_url=item.thumbnail_url,
        start_time_sec=start_time_sec,
        clip_duration_sec=clip_duration_sec,
        source_duration_sec=item.duration_sec,
        expected_size=item.size_bytes,
        source_library_id=item.id,
    )


@router.post("/gifs", response_model=DownloadJobResponse)
async def create_device_gif(
    file: UploadFile = File(...),
    start_time_sec: float = Query(..., alias="startTimeSec"),
    clip_duration_sec: float = Query(..., alias="clipDurationSec"),
    source_duration_sec: float = Query(0, alias="sourceDurationSec"),
    encoded_filename: str | None = Header(default=None, alias="X-MediaDock-Filename"),
    current_user: AuthUser = Depends(get_current_user_or_guest),
    db: AsyncSession = Depends(get_db),
) -> DownloadJobResponse:
    original_filename = Path(
        unquote(encoded_filename or file.filename or "", errors="replace").replace(
            "\\", "/"
        )
    ).name
    title = Path(original_filename).stem or "On-device video"
    user_repo = UserRepository(db)
    await user_repo.get_or_create(
        current_user.user_id,
        current_user.email,
        touch_guest_session=current_user.role == "guest",
    )
    return await _create_uploaded_gif_job(
        file,
        current_user,
        db,
        original_filename=original_filename,
        title=title,
        creator="On this device",
        source_url="",
        thumbnail_url=None,
        start_time_sec=start_time_sec,
        clip_duration_sec=clip_duration_sec,
        source_duration_sec=source_duration_sec,
    )


@router.post("/downloads", response_model=DownloadJobResponse)
async def start_download(
    payload: DownloadRequestSchema,
    current_user: AuthUser = Depends(get_current_user_or_guest),
    db: AsyncSession = Depends(get_db),
) -> DownloadJobResponse:
    _validate_guest_media_url(current_user, payload.sourceUrl)
    try:
        resolve_destination(current_user.user_id, payload.destination)
    except StorageError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc

    if settings.storage_quota_bytes:
        used_bytes = await _get_user_storage_bytes(db, current_user.user_id)
        if used_bytes >= settings.storage_quota_bytes:
            raise HTTPException(
                status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                detail="Storage quota exceeded. Remove files or increase STORAGE_QUOTA_BYTES.",
            )

    user_repo = UserRepository(db)
    await user_repo.get_or_create(
        current_user.user_id,
        current_user.email,
        touch_guest_session=current_user.role == "guest",
    )
    job_id = str(uuid4())
    selection = payload.selection or {}
    mode = str(selection.get("mode") or "video+audio")
    kind = "audio" if mode == "audio" else "video"
    if kind == "audio":
        audio_format = str(selection.get("audioFormat") or "m4a").lower()
        extension = audio_format if audio_format in {"mp3", "m4a", "wav", "flac"} else "m4a"
    else:
        container = str(selection.get("container") or "mp4").lower()
        extension = container if container in {"mp4", "webm"} else "mp4"
    quality = (
        selection.get("videoQuality")
        or selection.get("audioFormat")
        or "best"
    )
    job = DownloadJob(
        id=job_id,
        user_id=current_user.user_id,
        source_url=payload.sourceUrl,
        title=payload.title,
        creator=payload.creator,
        thumbnail_url=payload.thumbnailUrl,
        duration_sec=payload.durationSec,
        kind=kind,
        extension=extension,
        quality_label=str(quality),
        priority="normal",
        destination=payload.destination,
        filename=payload.filename,
        selection_json=json.dumps(selection),
        status="queued",
        progress=0.0,
        downloaded_bytes=0,
        total_bytes=None,
        speed_bps=None,
        eta_sec=None,
        file_path=None,
        error=None,
        created_at=datetime.now(timezone.utc),
        completed_at=None,
    )
    db.add(job)
    await db.commit()
    await db.refresh(job)
    await queue_download_job(job.id)
    return DownloadJobResponse(**_serialize_download(job))


@router.get("/downloads/{job_id}")
async def get_download(job_id: str, current_user: AuthUser = Depends(get_current_user_or_guest), db: AsyncSession = Depends(get_db)) -> dict:
    result = await db.execute(
        select(DownloadJob).where(DownloadJob.id == job_id, DownloadJob.user_id == current_user.user_id)
    )
    job = result.scalar_one_or_none()
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Download job not found.")
    return _serialize_download(job)


@router.post("/downloads/{job_id}/pause")
async def pause_download(job_id: str, current_user: AuthUser = Depends(get_current_user_or_guest), db: AsyncSession = Depends(get_db)) -> dict:
    result = await db.execute(
        select(DownloadJob).where(DownloadJob.id == job_id, DownloadJob.user_id == current_user.user_id)
    )
    job = result.scalar_one_or_none()
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Download job not found.")
    if job.status not in {"queued", "downloading", "processing"}:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only queued or active downloads can be paused.",
        )
    job.status = "paused"
    await db.commit()
    stop_download_job(job_id, "paused")
    return _serialize_download(job)


@router.post("/downloads/{job_id}/resume")
async def resume_download(job_id: str, current_user: AuthUser = Depends(get_current_user_or_guest), db: AsyncSession = Depends(get_db)) -> dict:
    result = await db.execute(
        select(DownloadJob).where(DownloadJob.id == job_id, DownloadJob.user_id == current_user.user_id)
    )
    job = result.scalar_one_or_none()
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Download job not found.")
    if job.status != "paused":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only paused downloads can be resumed.",
        )
    job.status = "queued"
    job.progress = 0.0
    job.downloaded_bytes = 0
    job.total_bytes = None
    job.speed_bps = 0
    job.eta_sec = 0
    job.completed_at = None
    await db.commit()
    await queue_download_job(job.id)
    return _serialize_download(job)


@router.post("/downloads/{job_id}/cancel")
async def cancel_download(job_id: str, current_user: AuthUser = Depends(get_current_user_or_guest), db: AsyncSession = Depends(get_db)) -> dict:
    result = await db.execute(
        select(DownloadJob).where(DownloadJob.id == job_id, DownloadJob.user_id == current_user.user_id)
    )
    job = result.scalar_one_or_none()
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Download job not found.")
    if job.status not in {"queued", "downloading", "processing", "paused"}:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only queued or active downloads can be cancelled.",
        )
    previous_status = job.status
    job.status = "cancelled"
    job.completed_at = datetime.now(timezone.utc)
    await db.commit()
    stop_download_job(job_id, "cancelled")
    if previous_status in {"queued", "paused"}:
        _remove_transcode_upload(job)
    return _serialize_download(job)


@router.post("/downloads/{job_id}/retry")
async def retry_download(job_id: str, current_user: AuthUser = Depends(get_current_user_or_guest), db: AsyncSession = Depends(get_db)) -> dict:
    result = await db.execute(
        select(DownloadJob).where(DownloadJob.id == job_id, DownloadJob.user_id == current_user.user_id)
    )
    job = result.scalar_one_or_none()
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Download job not found.")
    if job.status != "failed":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only failed downloads can be retried.",
        )
    selection = _download_selection(job)
    operation = selection.get("operation")
    if operation == "hls-streaming":
        source_mode = selection.get("sourceMode")
        if source_mode == "uploaded":
            extension = selection.get("inputExtension")
            source_available = (
                isinstance(extension, str)
                and transcode_input_path(job.user_id, job.id, extension).is_file()
            )
        elif source_mode == "library":
            library_id = selection.get("sourceLibraryId")
            source_item = await db.scalar(
                select(LibraryItem).where(
                    LibraryItem.id == library_id,
                    LibraryItem.user_id == current_user.user_id,
                    LibraryItem.kind == "video",
                )
            ) if isinstance(library_id, str) else None
            source_available = bool(source_item and source_item.file_path)
        else:
            source_available = False
        if not source_available:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="The source video is no longer available. Prepare its HLS stream again.",
            )
    elif operation in {
        "video-transcode",
        "video-compression",
        "audio-extraction",
        "gif-conversion",
    }:
        extension = selection.get("inputExtension")
        if not isinstance(extension, str) or not transcode_input_path(
            job.user_id, job.id, extension
        ).is_file():
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="The uploaded source video is no longer available. Upload it again.",
            )
    job.status = "queued"
    job.progress = 0.0
    job.attempt_count = 0
    job.downloaded_bytes = 0
    job.total_bytes = None
    job.speed_bps = None
    job.eta_sec = None
    job.file_path = None
    job.error = None
    job.completed_at = None
    await db.commit()
    await queue_download_job(job.id)
    return _serialize_download(job)


@router.delete("/downloads/{job_id}")
async def remove_download(job_id: str, current_user: AuthUser = Depends(get_current_user_or_guest), db: AsyncSession = Depends(get_db)) -> dict:
    result = await db.execute(
        select(DownloadJob).where(DownloadJob.id == job_id, DownloadJob.user_id == current_user.user_id)
    )
    job = result.scalar_one_or_none()
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Download job not found.")
    if job.status not in {"downloading", "processing"}:
        _remove_transcode_upload(job)
    await db.delete(job)
    await db.commit()
    stop_download_job(job_id, "cancelled")
    return {"status": "removed", "id": job_id}


@router.post("/downloads/{job_id}/device-saved")
async def mark_download_saved_to_device(
    job_id: str,
    payload: DeviceSavedRequest,
    current_user: AuthUser = Depends(get_current_user_or_guest),
    db: AsyncSession = Depends(get_db),
) -> dict:
    job = await db.scalar(
        select(DownloadJob).where(
            DownloadJob.id == job_id,
            DownloadJob.user_id == current_user.user_id,
        )
    )
    if job is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Download job not found.")
    if job.status != "completed":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Only completed downloads can be saved to the device.",
        )

    path = job.file_path
    if path:
        try:
            managed_path = _resolve_managed_path(path, current_user.user_id)
        except (OSError, RuntimeError, ValueError) as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="The download file is outside the user's managed storage directory.",
            ) from exc
        managed_path.unlink(missing_ok=True)

    job.file_path = None
    library = await db.get(LibraryItem, f"lib_{job.id}")
    if library is not None and library.user_id == current_user.user_id:
        library.file_path = ""
        library.filename = payload.filename
    history = await db.get(HistoryItem, f"hist_{job.id}")
    if history is not None and history.user_id == current_user.user_id:
        history.file_path = None
    await db.commit()
    return {"status": "saved", "id": job_id, "filename": payload.filename}


async def _resolve_owned_media_file(path: str, user_id: str, db: AsyncSession) -> Path:
    owned = False
    for model in (LibraryItem, HistoryItem, DownloadJob):
        result = await db.execute(
            select(model.id).where(model.user_id == user_id, model.file_path == path).limit(1)
        )
        if result.scalar_one_or_none() is not None:
            owned = True
            break
    if not owned:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Media file not found.")

    try:
        resolved_path = _resolve_managed_path(path, user_id, strict=True)
    except (OSError, RuntimeError, ValueError) as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Media file not found.") from exc
    if not resolved_path.is_file():
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Media file not found.")
    return resolved_path


def _resolve_managed_path(path: str, user_id: str, strict: bool = False) -> Path:
    resolved_path = Path(path).resolve(strict=strict)
    resolved_path.relative_to(user_storage_root(user_id))
    return resolved_path


async def _remove_library_record(
    item: LibraryItem,
    user_id: str,
    db: AsyncSession,
) -> None:
    thumbnail_paths: tuple[Path, Path, Path] = ()
    thumbnail_source_path: Path | None = None
    hls_directory: Path | None = None
    if item.kind == "video":
        try:
            thumbnail_paths = video_thumbnail_paths(user_id, item.id)
            thumbnail_source_path = video_thumbnail_source_path(user_id, item.id)
            hls_directory = hls_stream_path(user_id, item.id)
        except StorageError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="The video assets are outside the user's managed storage directory.",
            ) from exc
    if item.file_path:
        try:
            path = _resolve_managed_path(item.file_path, user_id)
        except (OSError, RuntimeError, ValueError) as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="The library file is outside the user's managed storage directory.",
            ) from exc
        path.unlink(missing_ok=True)
    for path in thumbnail_paths:
        try:
            path.unlink(missing_ok=True)
        except OSError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="The video thumbnails could not be removed from managed storage.",
            ) from exc
    if thumbnail_source_path is not None:
        try:
            thumbnail_source_path.unlink(missing_ok=True)
            thumbnail_source_path.with_suffix(".uploading").unlink(missing_ok=True)
        except OSError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="The temporary video source could not be removed from managed storage.",
            ) from exc
    if hls_directory is not None:
        try:
            shutil.rmtree(hls_directory, ignore_errors=False)
        except FileNotFoundError:
            pass
        except OSError as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="The prepared HLS stream could not be removed from managed storage.",
            ) from exc
    if thumbnail_paths:
        try:
            thumbnail_paths[0].parent.rmdir()
        except OSError:
            pass
    await db.delete(item)


@router.post("/files/open-session")
async def create_file_open_session(
    payload: FileOpenSessionRequest,
    current_user: AuthUser = Depends(get_current_user_or_guest),
    db: AsyncSession = Depends(get_db),
) -> dict:
    file_path = await _resolve_owned_media_file(payload.path, current_user.user_id, db)
    return {"ticket": create_file_access_ticket(current_user.user_id, str(file_path))}


@router.get("/files/thumbnails/{ticket}", include_in_schema=False)
async def open_video_thumbnail(ticket: str) -> FileResponse:
    try:
        user_id, path, disposition = read_file_access_ticket(ticket)
        file_path = _resolve_managed_path(path, user_id, strict=True)
        thumbnail_root = (user_storage_root(user_id) / ".thumbnails").resolve()
        file_path.relative_to(thumbnail_root)
    except (OSError, RuntimeError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Video thumbnail not found.",
        ) from exc
    if disposition != "inline" or not file_path.is_file():
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Video thumbnail not found.",
        )
    return FileResponse(
        file_path,
        media_type="image/jpeg",
        headers={
            "Cache-Control": "private, max-age=3600",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.post("/files/download-session")
async def create_file_download_session(
    payload: FileOpenSessionRequest,
    current_user: AuthUser = Depends(get_current_user_or_guest),
    db: AsyncSession = Depends(get_db),
) -> dict:
    file_path = await _resolve_owned_media_file(payload.path, current_user.user_id, db)
    ticket = create_file_access_ticket(current_user.user_id, str(file_path), disposition="attachment")
    return {"ticket": ticket}


@router.get("/files/open/{ticket}", include_in_schema=False)
async def open_media_file(ticket: str, db: AsyncSession = Depends(get_db)) -> FileResponse:
    try:
        user_id, path, disposition = read_file_access_ticket(ticket)
    except ValueError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Media file not found.") from exc

    file_path = await _resolve_owned_media_file(path, user_id, db)
    return FileResponse(
        file_path,
        filename=file_path.name,
        content_disposition_type=disposition,
        headers={
            "Cache-Control": "private, no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff",
        },
    )


@router.get("/library")
async def list_library(
    kind: str | None = Query(default=None),
    search: str | None = Query(default=None),
    current_user: AuthUser = Depends(get_current_user_or_guest),
    db: AsyncSession = Depends(get_db),
) -> list[dict]:
    query = select(LibraryItem).where(LibraryItem.user_id == current_user.user_id)
    if kind:
        if kind not in {"video", "audio"}:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="Library kind must be 'video' or 'audio'.",
            )
        query = query.where(LibraryItem.kind == kind)
    if search:
        escaped_search = search.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        query = query.where(
            LibraryItem.title.ilike(f"%{escaped_search}%", escape="\\")
            | LibraryItem.creator.ilike(f"%{escaped_search}%", escape="\\")
            | LibraryItem.filename.ilike(f"%{escaped_search}%", escape="\\")
        )
    result = await db.execute(query.order_by(LibraryItem.downloaded_at.desc()))
    return [_serialize_library(item) for item in result.scalars().all()]


@router.post("/library/{library_id}/thumbnails")
async def upload_video_thumbnail_source(
    library_id: str,
    file: UploadFile = File(...),
    current_user: AuthUser = Depends(get_current_user_or_guest),
    db: AsyncSession = Depends(get_db),
) -> dict:
    item = await db.scalar(
        select(LibraryItem).where(
            LibraryItem.id == library_id,
            LibraryItem.user_id == current_user.user_id,
        )
    )
    if item is None or item.kind != "video":
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Video library item not found.",
        )
    if item.thumbnail_generation_status in {"ready", "pending", "processing"}:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Video previews are already queued, ready, or currently processing.",
        )

    if item.file_path:
        try:
            managed_path = _resolve_managed_path(item.file_path, current_user.user_id)
        except (OSError, RuntimeError, ValueError) as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="The video source is outside the user's managed storage directory.",
            ) from exc
        if managed_path.is_file():
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="The server already has this video and can generate its previews.",
            )

    upload_size = file.size
    if upload_size is None or upload_size <= 0:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Choose a non-empty video file.",
        )
    if upload_size != item.size_bytes:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="The selected video size does not match this library item.",
        )
    if upload_size > settings.max_video_upload_bytes:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=(
                f"The video exceeds the "
                f"{settings.max_video_upload_bytes // 1_000_000} MB upload limit."
            ),
        )
    try:
        free_bytes = storage_disk_free_bytes()
    except OSError as exc:
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail="The backend could not check available upload storage.",
        ) from exc
    if free_bytes < (upload_size * 2) + _TRANSCODE_DISK_RESERVE_BYTES:
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail="The backend does not have enough free storage for this video upload.",
        )

    try:
        source_path = video_thumbnail_source_path(current_user.user_id, library_id)
    except StorageError as exc:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail=str(exc),
        ) from exc
    upload_path = source_path.with_suffix(".uploading")
    received_bytes = 0
    try:
        upload_path.parent.mkdir(parents=True, exist_ok=True)
        with upload_path.open("wb") as output_file:
            while chunk := await file.read(_TRANSCODE_UPLOAD_WRITE_BUFFER_BYTES):
                received_bytes += len(chunk)
                if received_bytes > item.size_bytes:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="The selected video size does not match this library item.",
                    )
                output_file.write(chunk)
        if received_bytes != item.size_bytes:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="The selected video size does not match this library item.",
            )
        upload_path.replace(source_path)
        item.thumbnail_generation_status = "pending"
        await db.commit()
    except HTTPException:
        upload_path.unlink(missing_ok=True)
        raise
    except OSError as exc:
        upload_path.unlink(missing_ok=True)
        source_path.unlink(missing_ok=True)
        raise HTTPException(
            status_code=status.HTTP_507_INSUFFICIENT_STORAGE,
            detail="The backend could not store the uploaded video.",
        ) from exc
    except BaseException:
        upload_path.unlink(missing_ok=True)
        source_path.unlink(missing_ok=True)
        raise
    finally:
        await file.close()

    await queue_video_thumbnail(library_id)
    return {
        "status": "queued",
        "id": library_id,
        "thumbnailGenerationStatus": "pending",
    }


@router.delete("/library/{library_id}")
async def remove_library_item(library_id: str, current_user: AuthUser = Depends(get_current_user_or_guest), db: AsyncSession = Depends(get_db)) -> dict:
    result = await db.execute(
        select(LibraryItem).where(LibraryItem.id == library_id, LibraryItem.user_id == current_user.user_id)
    )
    item = result.scalar_one_or_none()
    if item is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Library item not found.")
    if item.kind == "video":
        jobs = await db.execute(
            select(DownloadJob.id, DownloadJob.selection_json).where(
                DownloadJob.user_id == current_user.user_id,
                DownloadJob.status.in_(("queued", "downloading", "processing")),
            )
        )
        for _, selection_json in jobs.all():
            if not selection_json:
                continue
            try:
                selection = json.loads(selection_json)
            except json.JSONDecodeError:
                continue
            if (
                isinstance(selection, dict)
                and selection.get("operation") == "hls-streaming"
                and selection.get("sourceLibraryId") == item.id
            ):
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="Wait for HLS preparation to finish before removing this video.",
                )
    await _remove_library_record(item, current_user.user_id, db)
    if library_id.startswith("lib_"):
        linked_history = await db.get(HistoryItem, f"hist_{library_id[4:]}")
        if linked_history is not None and linked_history.user_id == current_user.user_id:
            await db.delete(linked_history)
        linked_job = await db.get(DownloadJob, library_id[4:])
        if linked_job is not None and linked_job.user_id == current_user.user_id:
            linked_job.file_path = None
    await db.commit()
    return {"status": "removed", "id": library_id}


@router.get("/history")
async def list_history(current_user: AuthUser = Depends(get_current_user_or_guest), db: AsyncSession = Depends(get_db)) -> list[dict]:
    result = await db.execute(
        select(HistoryItem).where(HistoryItem.user_id == current_user.user_id).order_by(HistoryItem.timestamp.desc())
    )
    items = result.scalars().all()
    library_ids = [
        f"lib_{item.id[5:]}"
        for item in items
        if item.id.startswith("hist_")
    ]
    library_items = {}
    if library_ids:
        library_result = await db.execute(
            select(LibraryItem).where(
                LibraryItem.user_id == current_user.user_id,
                LibraryItem.id.in_(library_ids),
            )
        )
        library_items = {item.id: item for item in library_result.scalars().all()}
    return [
        _serialize_history(
            item,
            library_items.get(f"lib_{item.id[5:]}")
            if item.id.startswith("hist_")
            else None,
        )
        for item in items
    ]


@router.delete("/history/{history_id}")
async def remove_history_item(history_id: str, current_user: AuthUser = Depends(get_current_user_or_guest), db: AsyncSession = Depends(get_db)) -> dict:
    result = await db.execute(
        select(HistoryItem).where(HistoryItem.id == history_id, HistoryItem.user_id == current_user.user_id)
    )
    item = result.scalar_one_or_none()
    if item is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="History item not found.")
    if history_id.startswith("hist_"):
        linked_library = await db.get(LibraryItem, f"lib_{history_id[5:]}")
        if linked_library is not None and linked_library.user_id == current_user.user_id:
            await _remove_library_record(linked_library, current_user.user_id, db)
        linked_job = await db.get(DownloadJob, history_id[5:])
        if linked_job is not None and linked_job.user_id == current_user.user_id:
            if linked_job.file_path:
                try:
                    path = _resolve_managed_path(linked_job.file_path, current_user.user_id)
                except (OSError, RuntimeError, ValueError) as exc:
                    raise HTTPException(
                        status_code=status.HTTP_409_CONFLICT,
                        detail="The download file is outside the user's managed storage directory.",
                    ) from exc
                path.unlink(missing_ok=True)
            await db.delete(linked_job)
    await db.delete(item)
    await db.commit()
    return {"status": "removed", "id": history_id}


@router.delete("/history")
async def clear_history(current_user: AuthUser = Depends(get_current_user_or_guest), db: AsyncSession = Depends(get_db)) -> dict:
    await db.execute(delete(HistoryItem).where(HistoryItem.user_id == current_user.user_id))
    await db.commit()
    return {"status": "cleared"}


@router.delete("/guest-session")
async def clear_guest_session(
    current_user: AuthUser = Depends(get_current_user_or_guest),
    db: AsyncSession = Depends(get_db),
) -> dict:
    if current_user.role != "guest":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Only guest sessions can be cleared this way.",
        )

    jobs = (
        await db.scalars(
            select(DownloadJob).where(DownloadJob.user_id == current_user.user_id)
        )
    ).all()
    paths = {job.file_path for job in jobs if job.file_path}
    library_items = await db.scalars(
        select(LibraryItem).where(LibraryItem.user_id == current_user.user_id)
    )
    for item in library_items.all():
        if item.file_path:
            paths.add(item.file_path)
        if item.kind == "video":
            try:
                paths.update(
                    str(path)
                    for path in video_thumbnail_paths(current_user.user_id, item.id)
                )
            except StorageError as exc:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail="A guest video thumbnail is outside its managed storage directory.",
                ) from exc
    history_paths = await db.scalars(
        select(HistoryItem.file_path).where(
            HistoryItem.user_id == current_user.user_id,
            HistoryItem.file_path.is_not(None),
        )
    )
    paths.update(path for path in history_paths.all() if path)
    for job in jobs:
        stop_download_job(job.id, "cancelled")
        _remove_transcode_upload(job)
    for managed_file in paths:
        try:
            path = _resolve_managed_path(managed_file, current_user.user_id)
        except (OSError, RuntimeError, ValueError) as exc:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="A guest download file is outside its managed storage directory.",
            ) from exc
        path.unlink(missing_ok=True)

    try:
        hls_root = hls_stream_root(current_user.user_id)
        hls_root.relative_to(user_storage_root(current_user.user_id))
        shutil.rmtree(hls_root, ignore_errors=False)
    except FileNotFoundError:
        pass
    except (OSError, RuntimeError, StorageError, ValueError) as exc:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Guest HLS streams are outside managed storage or could not be removed.",
        ) from exc

    await db.execute(delete(HistoryItem).where(HistoryItem.user_id == current_user.user_id))
    await db.execute(delete(LibraryItem).where(LibraryItem.user_id == current_user.user_id))
    await db.execute(delete(DownloadJob).where(DownloadJob.user_id == current_user.user_id))
    guest_user = await db.get(User, current_user.user_id)
    if guest_user is not None:
        await db.delete(guest_user)
    await db.commit()
    return {"status": "cleared"}


@router.get("/stats/overview")
async def get_overview(days: int = Query(default=7, ge=1, le=365), current_user: AuthUser = Depends(get_current_user_or_guest), db: AsyncSession = Depends(get_db)) -> dict:
    today = datetime.now(timezone.utc).date()
    start_date = today - timedelta(days=days - 1)
    start_timestamp = datetime.combine(start_date, datetime.min.time(), tzinfo=timezone.utc)
    end_timestamp = datetime.combine(today + timedelta(days=1), datetime.min.time(), tzinfo=timezone.utc)
    totals = await db.execute(
        select(
            func.count(HistoryItem.id),
            func.sum(case((HistoryItem.status == "completed", 1), else_=0)),
            func.sum(case((HistoryItem.status == "failed", 1), else_=0)),
        ).where(
            HistoryItem.user_id == current_user.user_id,
            HistoryItem.timestamp >= start_timestamp,
            HistoryItem.timestamp < end_timestamp,
        )
    )
    count, completed, failed = totals.one()
    quota_bytes = settings.storage_quota_bytes or None
    backend_storage_bytes = await _get_user_storage_bytes(db, current_user.user_id)
    storage_bytes = backend_storage_bytes
    activity_result = await db.execute(
        select(HistoryItem.timestamp, HistoryItem.kind).where(
            HistoryItem.user_id == current_user.user_id,
            HistoryItem.timestamp >= start_timestamp,
            HistoryItem.timestamp < end_timestamp,
        )
    )
    activity_counts: dict[str, dict[str, int]] = {}
    for timestamp, kind in activity_result.all():
        day = timestamp.date().isoformat()
        counts = activity_counts.setdefault(day, {"video": 0, "audio": 0})
        if kind in counts:
            counts[kind] += 1
    activity = [
        {
            "date": (start_date + timedelta(days=offset)).isoformat(),
            **activity_counts.get(
                (start_date + timedelta(days=offset)).isoformat(),
                {"video": 0, "audio": 0},
            ),
        }
        for offset in range(days)
    ]
    return {
        "totalDownloads": int(count or 0),
        "completed": int(completed or 0),
        "failed": int(failed or 0),
        "storageBytes": storage_bytes,
        "storageQuotaBytes": quota_bytes,
        "storageRemainingBytes": max(quota_bytes - backend_storage_bytes, 0) if quota_bytes is not None else None,
        "storageDiskFreeBytes": storage_disk_free_bytes(),
        "activity": activity,
    }


async def _get_user_storage_bytes(db: AsyncSession, user_id: str) -> int:
    result = await db.execute(
        select(func.coalesce(func.sum(LibraryItem.size_bytes), 0)).where(
            LibraryItem.user_id == user_id,
            LibraryItem.file_path != "",
        )
    )
    return int(result.scalar_one()) + hls_stream_size_bytes(user_id)
