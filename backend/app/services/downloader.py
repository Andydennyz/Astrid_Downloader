from __future__ import annotations

import asyncio
import json
import logging
import math
import shutil
import threading
from datetime import datetime, timezone
from pathlib import Path
import re
from typing import Any

import yt_dlp
from sqlalchemy import func, select
from sqlalchemy.exc import SQLAlchemyError

from app.core.config import settings
from app.database.connection import SessionLocal
from app.database.models import DownloadJob, HistoryItem, LibraryItem
from app.services.storage import (
    StorageError,
    cleanup_partial_output,
    hls_stream_path,
    hls_stream_size_bytes,
    resolve_destination,
    safe_filename,
    storage_disk_free_bytes,
    transcode_input_path,
    user_storage_root,
    video_thumbnail_path,
    video_thumbnail_paths,
    video_thumbnail_source_path,
)

logger = logging.getLogger(__name__)
_TRANSCODE_DISK_RESERVE_BYTES = 128 * 1024 * 1024
_VIDEO_THUMBNAIL_POSITIONS = (0.25, 0.5, 0.75)
_HLS_RENDITIONS = (
    (360, 800, 96),
    (480, 1400, 128),
    (720, 2800, 128),
    (1080, 5000, 192),
)


class DownloadWorker:
    def __init__(self) -> None:
        self._queue: asyncio.Queue[str | None] = asyncio.Queue()
        self._thumbnail_queue: asyncio.Queue[str | None] = asyncio.Queue()
        self._queued_ids: set[str] = set()
        self._queued_thumbnail_ids: set[str] = set()
        self._active_events: dict[str, threading.Event] = {}
        self._stop_reasons: dict[str, str] = {}
        self._task: asyncio.Task[None] | None = None
        self._thumbnail_task: asyncio.Task[None] | None = None
        self._stopping = False

    async def start(self) -> None:
        if (
            self._task is not None
            and not self._task.done()
            and self._thumbnail_task is not None
            and not self._thumbnail_task.done()
        ):
            return
        self._stopping = False
        while True:
            try:
                self._queue.get_nowait()
            except asyncio.QueueEmpty:
                break
            else:
                self._queue.task_done()
        self._queued_ids.clear()
        while True:
            try:
                self._thumbnail_queue.get_nowait()
            except asyncio.QueueEmpty:
                break
            else:
                self._thumbnail_queue.task_done()
        self._queued_thumbnail_ids.clear()
        await self._recover_jobs()
        await self._recover_video_thumbnails()
        self._task = asyncio.create_task(self._run())
        self._thumbnail_task = asyncio.create_task(self._run_thumbnail_queue())
        logger.info(
            "Download worker started",
            extra={
                "event": "download.worker.started",
                "queued_jobs": len(self._queued_ids),
                "active_jobs": len(self._active_events),
            },
        )

    async def enqueue(self, job_id: str) -> None:
        if self._stopping or job_id in self._queued_ids:
            return
        self._queued_ids.add(job_id)
        await self._queue.put(job_id)

    async def enqueue_video_thumbnail(self, library_id: str) -> None:
        if self._stopping or library_id in self._queued_thumbnail_ids:
            return
        self._queued_thumbnail_ids.add(library_id)
        await self._thumbnail_queue.put(library_id)

    async def stop(self) -> None:
        task = self._task
        thumbnail_task = self._thumbnail_task
        if (
            (task is None or task.done())
            and (thumbnail_task is None or thumbnail_task.done())
        ):
            self._task = None
            self._thumbnail_task = None
            return

        self._stopping = True
        for job_id, event in self._active_events.items():
            self._stop_reasons[job_id] = "queued"
            event.set()

        if task is not None and not task.done():
            while True:
                try:
                    queued_id = self._queue.get_nowait()
                except asyncio.QueueEmpty:
                    break
                self._queue.task_done()
                if queued_id is not None:
                    self._queued_ids.discard(queued_id)
            await self._queue.put(None)
            await task
        self._task = None
        if thumbnail_task is not None and not thumbnail_task.done():
            while True:
                try:
                    queued_id = self._thumbnail_queue.get_nowait()
                except asyncio.QueueEmpty:
                    break
                self._thumbnail_queue.task_done()
                if queued_id is not None:
                    self._queued_thumbnail_ids.discard(queued_id)
            await self._thumbnail_queue.put(None)
            await thumbnail_task
        self._thumbnail_task = None
        logger.info("Download worker stopped", extra={"event": "download.worker.stopped"})

    def request_stop(self, job_id: str, reason: str) -> None:
        event = self._active_events.get(job_id)
        if event is not None:
            self._stop_reasons[job_id] = reason
            event.set()

    async def _recover_jobs(self) -> None:
        if SessionLocal is None:
            return

        async with SessionLocal() as session:
            result = await session.execute(
                select(DownloadJob).where(
                    DownloadJob.status.in_(("queued", "downloading", "processing"))
                )
            )
            jobs = result.scalars().all()
            recovered_ids: list[str] = []
            for job in jobs:
                if job.status in {"downloading", "processing"}:
                    job.status = "queued"
                    job.progress = 0.0
                    job.downloaded_bytes = 0
                    job.total_bytes = None
                    job.speed_bps = 0
                    job.eta_sec = 0
                recovered_ids.append(job.id)
            await session.commit()

        for job_id in recovered_ids:
            await self.enqueue(job_id)
        if recovered_ids:
            logger.info(
                "Recovered interrupted download jobs",
                extra={"event": "download.jobs.recovered", "recovered_jobs": len(recovered_ids)},
            )

    async def _recover_video_thumbnails(self) -> None:
        if SessionLocal is None:
            return

        async with SessionLocal() as session:
            result = await session.execute(
                select(LibraryItem).where(
                    LibraryItem.kind == "video",
                    LibraryItem.thumbnail_generation_status.in_(
                        ("pending", "processing")
                    ),
                )
            )
            items = result.scalars().all()
            library_ids: list[str] = []
            for item in items:
                if item.thumbnail_generation_status == "processing":
                    item.thumbnail_generation_status = "pending"
                library_ids.append(item.id)
            await session.commit()

        for library_id in library_ids:
            await self.enqueue_video_thumbnail(library_id)
        if library_ids:
            logger.info(
                "Queued video thumbnails for generation",
                extra={
                    "event": "video.thumbnails.recovered",
                    "queued_items": len(library_ids),
                },
            )

    async def _run(self) -> None:
        while True:
            job_id = await self._queue.get()
            try:
                if job_id is None:
                    return
                self._queued_ids.discard(job_id)
                await self._process_job(job_id)
            except Exception:
                logger.exception(
                    "Unexpected error while processing download job",
                    extra={"event": "download.job.unexpected_error", "job_id": job_id},
                )
            finally:
                self._queue.task_done()

    async def _run_thumbnail_queue(self) -> None:
        while True:
            library_id = await self._thumbnail_queue.get()
            try:
                if library_id is None:
                    return
                self._queued_thumbnail_ids.discard(library_id)
                await self._process_video_thumbnails(library_id)
            except Exception:
                logger.exception(
                    "Unexpected error while generating video thumbnails",
                    extra={
                        "event": "video.thumbnails.unexpected_error",
                        "library_id": library_id,
                    },
                )
            finally:
                self._thumbnail_queue.task_done()

    async def _process_video_thumbnails(self, library_id: str) -> None:
        if SessionLocal is None:
            return

        async with SessionLocal() as session:
            item = await session.get(LibraryItem, library_id)
            if (
                item is None
                or item.kind != "video"
                or item.thumbnail_generation_status == "ready"
            ):
                return
            item.thumbnail_generation_status = "processing"
            await session.commit()
            user_id = item.user_id
            source_path_value = item.file_path

        source_path = Path(source_path_value) if source_path_value else None
        if source_path is None or not source_path.is_file():
            try:
                source_path = video_thumbnail_source_path(user_id, library_id)
            except StorageError:
                source_path = None
        try:
            if source_path is None:
                raise ValueError("The source video is no longer available.")
            duration_sec = await self._generate_video_thumbnail_files(
                user_id,
                library_id,
                source_path,
            )
        except (OSError, StorageError, ValueError, json.JSONDecodeError) as exc:
            async with SessionLocal() as session:
                item = await session.get(LibraryItem, library_id)
                if item is not None:
                    item.thumbnail_generation_status = "failed"
                    await session.commit()
            self._remove_video_thumbnail_source(user_id, library_id)
            logger.warning(
                "Could not generate video thumbnails",
                extra={
                    "event": "video.thumbnails.failed",
                    "library_id": library_id,
                    "error_type": type(exc).__name__,
                },
            )
            return

        async with SessionLocal() as session:
            item = await session.get(LibraryItem, library_id)
            if item is None:
                self._remove_video_thumbnail_files(user_id, library_id)
                self._remove_video_thumbnail_source(user_id, library_id)
                return
            item.thumbnail_generation_status = "ready"
            item.duration_sec = duration_sec
            await session.commit()
        self._remove_video_thumbnail_source(user_id, library_id)
        logger.info(
            "Generated video thumbnails",
            extra={
                "event": "video.thumbnails.completed",
                "library_id": library_id,
                "thumbnail_count": len(_VIDEO_THUMBNAIL_POSITIONS),
            },
        )

    async def _generate_video_thumbnail_files(
        self,
        user_id: str,
        library_id: str,
        source_path: Path,
    ) -> int:
        self._remove_video_thumbnail_files(user_id, library_id)
        source_path = source_path.resolve(strict=True)
        source_path.relative_to(user_storage_root(user_id))
        if not source_path.is_file():
            raise ValueError("The source video is no longer available.")
        duration_sec = await self._probe_video_duration(source_path)
        if duration_sec <= 0:
            raise ValueError("The source video has no readable duration.")

        generated_paths: list[Path] = []
        try:
            for index, position in enumerate(_VIDEO_THUMBNAIL_POSITIONS):
                output_path = video_thumbnail_path(user_id, library_id, index)
                output_path.parent.mkdir(parents=True, exist_ok=True)
                cleanup_partial_output(output_path)
                generated_paths.append(output_path)
                process = await asyncio.create_subprocess_exec(
                    "ffmpeg",
                    "-nostdin",
                    "-y",
                    "-v",
                    "error",
                    "-ss",
                    f"{duration_sec * position:.3f}",
                    "-i",
                    str(source_path),
                    "-map",
                    "0:v:0",
                    "-frames:v",
                    "1",
                    "-vf",
                    "scale=480:270:force_original_aspect_ratio=decrease",
                    "-q:v",
                    "5",
                    str(output_path),
                    stdout=asyncio.subprocess.DEVNULL,
                    stderr=asyncio.subprocess.PIPE,
                )
                try:
                    _, stderr = await asyncio.wait_for(
                        process.communicate(),
                        timeout=120,
                    )
                except TimeoutError:
                    process.kill()
                    await process.communicate()
                    raise ValueError("FFmpeg timed out while generating a preview.")
                if process.returncode != 0 or not output_path.is_file():
                    detail = (
                        stderr.decode(errors="replace").strip()
                        if stderr
                        else "FFmpeg did not produce a preview image."
                    )
                    raise ValueError(detail)
        except (OSError, ValueError):
            self._remove_video_thumbnail_paths(generated_paths)
            raise
        return duration_sec

    @staticmethod
    def _remove_video_thumbnail_paths(paths: list[Path]) -> None:
        for path in paths:
            try:
                path.unlink(missing_ok=True)
            except OSError:
                logger.exception("Could not remove incomplete video thumbnail %s", path)

    def _remove_video_thumbnail_files(self, user_id: str, library_id: str) -> None:
        try:
            paths = list(video_thumbnail_paths(user_id, library_id))
        except StorageError:
            logger.exception(
                "Could not resolve video thumbnails for removal",
                extra={"library_id": library_id},
            )
            return
        self._remove_video_thumbnail_paths(paths)

    @staticmethod
    def _remove_video_thumbnail_source(user_id: str, library_id: str) -> None:
        try:
            video_thumbnail_source_path(user_id, library_id).unlink(missing_ok=True)
        except (OSError, StorageError):
            logger.exception(
                "Could not remove temporary video source",
                extra={"library_id": library_id},
            )

    async def _process_job(self, job_id: str) -> None:
        if SessionLocal is None:
            return

        stop_event = threading.Event()
        self._active_events[job_id] = stop_event
        attempt_count = 0
        attempt_limit_reached = False
        async with SessionLocal() as session:
            result = await session.execute(select(DownloadJob).where(DownloadJob.id == job_id))
            job = result.scalar_one_or_none()
            if job is None:
                self._active_events.pop(job_id, None)
                return

            if job.status in {"cancelled", "failed", "completed", "paused"}:
                self._active_events.pop(job_id, None)
                self._stop_reasons.pop(job_id, None)
                return

            if job.attempt_count >= settings.download_max_retries + 1:
                attempt_limit_reached = True
            else:
                is_media_conversion = self._selection(job).get("operation") in {
                    "video-transcode",
                    "video-compression",
                    "audio-extraction",
                    "gif-conversion",
                    "hls-streaming",
                }
                job.status = "processing" if is_media_conversion else "downloading"
                job.progress = 0.0
                job.error = None
                job.attempt_count += 1
                attempt_count = job.attempt_count
                await session.commit()
                logger.info(
                    "Download attempt started",
                    extra={
                        "event": "download.job.started",
                        "job_id": job.id,
                        "attempt": attempt_count,
                        "kind": job.kind,
                    },
                )

        if attempt_limit_reached:
            await self._mark_failed(
                job_id,
                "Download attempt limit was reached before this worker restart.",
            )
            self._active_events.pop(job_id, None)
            self._stop_reasons.pop(job_id, None)
            return

        operation = self._selection(job).get("operation")
        if operation == "hls-streaming":
            try:
                await self._process_hls_job(job, stop_event)
            finally:
                self._active_events.pop(job_id, None)
                self._stop_reasons.pop(job_id, None)
            return

        if operation in {
            "video-transcode",
            "video-compression",
            "audio-extraction",
            "gif-conversion",
        }:
            try:
                await self._process_uploaded_media(job, stop_event)
            finally:
                self._active_events.pop(job_id, None)
                self._stop_reasons.pop(job_id, None)
            return

        try:
            try:
                file_path = self._build_output_path(job)
                file_path.parent.mkdir(parents=True, exist_ok=True)
                existing_storage_bytes = await self._get_user_storage_bytes(job.user_id)
            except (OSError, StorageError, ValueError) as exc:
                await self._mark_failed(job_id, str(exc))
                return

            loop = asyncio.get_running_loop()
            progress_updates: asyncio.Queue[dict[str, Any] | None] = asyncio.Queue(maxsize=1)
            progress_task = asyncio.create_task(self._sync_progress_loop(job_id, progress_updates))
            progress_state: dict[str, Any] = {
                "downloaded_bytes": 0,
                "total_bytes": None,
                "speed_bps": 0,
                "eta_sec": 0,
                "progress": 0.0,
            }

            def publish_progress(payload: dict[str, Any]) -> None:
                def replace_pending_update() -> None:
                    if progress_updates.full():
                        progress_updates.get_nowait()
                    progress_updates.put_nowait(payload)

                loop.call_soon_threadsafe(replace_pending_update)

            def _hook(info: dict[str, Any]) -> None:
                if stop_event.is_set():
                    raise yt_dlp.utils.DownloadError("Download stopped by request.")
                if info.get("status") == "downloading":
                    downloaded = int(info.get("downloaded_bytes") or 0)
                    if (
                        settings.storage_quota_bytes
                        and existing_storage_bytes + downloaded > settings.storage_quota_bytes
                    ):
                        raise yt_dlp.utils.DownloadError(
                            "Storage quota exceeded. Remove files or increase STORAGE_QUOTA_BYTES."
                        )
                    total = info.get("total_bytes_estimate") or info.get("total_bytes")
                    total_value = int(total) if total else None
                    progress_state.update(
                        {
                            "downloaded_bytes": downloaded,
                            "total_bytes": total_value,
                            "speed_bps": int(info.get("speed") or 0),
                            "eta_sec": int(info.get("eta") or 0),
                            "progress": 0.0
                            if total_value is None
                            else min(0.99, downloaded / max(total_value, 1)),
                        }
                    )
                    publish_progress(progress_state.copy())
                elif info.get("status") == "finished":
                    progress_state["progress"] = 1.0
                    publish_progress({**progress_state, "status": "processing"})

            ydl_opts: dict[str, Any] = {
                "noplaylist": True,
                "quiet": True,
                "no_warnings": True,
                "outtmpl": str(file_path),
                "format": self._pick_format(job),
                "retries": 10,
                "fragment_retries": 10,
                "extractor_retries": 3,
                "file_access_retries": 3,
                "progress_hooks": [_hook],
                "paths": {"home": str(file_path.parent)},
            }

            selection = self._selection(job)
            format_sort = self._format_sort(job)
            if format_sort:
                ydl_opts["format_sort"] = format_sort
            has_custom_format = bool(selection.get("customFormatId"))
            if job.kind == "audio" and not has_custom_format:
                ydl_opts["postprocessors"] = [{
                    "key": "FFmpegExtractAudio",
                    "preferredcodec": self._preferred_audio_codec(job.extension),
                    "preferredquality": "0",
                }]
                ydl_opts["format"] = "bestaudio/best"
            elif self._selection(job).get("mode") == "video+audio":
                container = str(self._selection(job).get("container") or "mp4").lower()
                ydl_opts["merge_output_format"] = container if container in {"mp4", "webm"} else "mp4"

            download_error: Exception | None = None
            downloaded_path: str | None = None
            try:
                downloaded_path = await asyncio.to_thread(self._download_sync, ydl_opts, job.source_url)
            except Exception as exc:  # noqa: BLE001
                download_error = exc
            finally:
                await progress_updates.put(None)
                await progress_task

            if download_error is not None or stop_event.is_set():
                if download_error is not None:
                    logger.warning(
                        "Download attempt failed",
                        extra={
                            "event": "download.job.attempt_failed",
                            "job_id": job_id,
                            "attempt": attempt_count,
                            "error_type": type(download_error).__name__,
                        },
                    )
                try:
                    cleanup_partial_output(file_path)
                except OSError:
                    logger.exception("Could not remove partial output for download job %s", job_id)
                stop_reason = self._stop_reasons.get(job_id)
                if stop_reason:
                    await self._mark_stopped(job_id, stop_reason)
                    return

                message = str(download_error or "Download was interrupted.")
                if (
                    attempt_count <= settings.download_max_retries
                    and "Storage quota exceeded" not in message
                ):
                    await self._mark_retry_queued(job_id, message)
                    logger.info(
                        "Download retry queued",
                        extra={
                            "event": "download.job.retry_queued",
                            "job_id": job_id,
                            "attempt": attempt_count,
                        },
                    )
                    delay = settings.download_retry_backoff_seconds * (2 ** (attempt_count - 1))
                    await asyncio.sleep(min(delay, 30))
                    stop_reason = self._stop_reasons.get(job_id)
                    if stop_reason:
                        await self._mark_stopped(job_id, stop_reason)
                    else:
                        await self.enqueue(job_id)
                else:
                    await self._mark_failed(job_id, message)
                return

            output_path = (
                Path(downloaded_path)
                if downloaded_path
                else self._final_output_path(file_path, job)
            )
            if not output_path.is_file() or output_path.stat().st_size <= 0:
                try:
                    cleanup_partial_output(file_path)
                except OSError:
                    logger.exception("Could not remove incomplete output for download job %s", job_id)
                await self._mark_failed(
                    job_id,
                    "The downloader completed without producing a media file.",
                )
                return
            await self._mark_completed(job_id, str(output_path))
        finally:
            self._active_events.pop(job_id, None)
            self._stop_reasons.pop(job_id, None)

    async def _process_uploaded_media(
        self, job: DownloadJob, stop_event: threading.Event
    ) -> None:
        selection = self._selection(job)
        operation = selection.get("operation")
        input_extension = selection.get("inputExtension")
        target_height = selection.get("targetHeight")
        output_format = selection.get("outputFormat")
        start_time_sec = selection.get("startTimeSec")
        clip_duration_sec = selection.get("clipDurationSec")
        audio_extensions = {
            "mp3": "mp3",
            "aac": "m4a",
            "wav": "wav",
            "flac": "flac",
            "ogg": "ogg",
        }
        is_video_transcode = operation == "video-transcode"
        is_video_compression = (
            operation == "video-compression" and job.extension == "mp4"
        )
        is_audio_extraction = (
            operation == "audio-extraction"
            and isinstance(output_format, str)
            and audio_extensions.get(output_format) == job.extension
        )
        is_gif_conversion = (
            operation == "gif-conversion"
            and job.extension == "gif"
            and isinstance(start_time_sec, (int, float))
            and not isinstance(start_time_sec, bool)
            and math.isfinite(start_time_sec)
            and isinstance(clip_duration_sec, (int, float))
            and not isinstance(clip_duration_sec, bool)
            and math.isfinite(clip_duration_sec)
            and start_time_sec >= 0
            and 0.5 <= clip_duration_sec <= 10
        )
        if (
            not isinstance(input_extension, str)
            or not (
                (
                    is_video_transcode
                    and isinstance(target_height, int)
                    and target_height in {360, 480, 720, 1080}
                )
                or is_video_compression
                or is_audio_extraction
                or is_gif_conversion
            )
        ):
            await self._mark_failed(job.id, "The media processing request is invalid.")
            return

        try:
            input_path = transcode_input_path(job.user_id, job.id, input_extension)
            output_path = Path(self._build_output_path(job))
            if not input_path.is_file():
                await self._mark_failed(
                    job.id,
                    "The uploaded source video is missing. Upload it again to convert it.",
                )
                return
            input_size = input_path.stat().st_size
            if input_size <= 0:
                await self._mark_failed(job.id, "The uploaded source video is empty.")
                return
            if storage_disk_free_bytes() < input_size + _TRANSCODE_DISK_RESERVE_BYTES:
                await self._mark_failed(
                    job.id,
                    "The backend does not have enough free storage to convert this video.",
                )
                return
            existing_storage_bytes = await self._get_user_storage_bytes(job.user_id)
            output_path.parent.mkdir(parents=True, exist_ok=True)
            cleanup_partial_output(output_path)
        except (OSError, StorageError, ValueError) as exc:
            await self._mark_failed(job.id, str(exc))
            return

        try:
            duration_sec = await self._probe_video_duration(input_path)
        except FileNotFoundError:
            await self._mark_failed(
                job.id,
                "The backend requires FFmpeg and FFprobe to convert videos.",
            )
            return
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            logger.warning(
                "Could not inspect uploaded video",
                extra={"event": "transcode.probe.failed", "job_id": job.id},
            )
            await self._mark_failed(
                job.id,
                "The uploaded file is not a valid video supported by FFmpeg.",
            )
            return
        if duration_sec <= 0:
            await self._mark_failed(
                job.id,
                "The uploaded video has no readable duration.",
            )
            return
        progress_duration_sec = duration_sec
        if is_gif_conversion:
            assert isinstance(start_time_sec, (int, float))
            assert isinstance(clip_duration_sec, (int, float))
            if start_time_sec + clip_duration_sec > duration_sec + 0.5:
                await self._mark_failed(
                    job.id,
                    "The selected GIF segment extends beyond the source video.",
                )
                return
            progress_duration_sec = float(clip_duration_sec)

        if SessionLocal is not None:
            async with SessionLocal() as session:
                stored_job = await session.get(DownloadJob, job.id)
                if stored_job is None or stored_job.status in {
                    "cancelled",
                    "paused",
                    "failed",
                }:
                    return
                stored_job.duration_sec = (
                    round(progress_duration_sec)
                    if is_gif_conversion
                    else duration_sec
                )
                await session.commit()

        if is_gif_conversion:
            command = self._build_gif_conversion_command(
                input_path,
                output_path,
                float(start_time_sec),
                float(clip_duration_sec),
            )
        elif is_audio_extraction:
            command = self._build_audio_extraction_command(
                input_path, output_path, output_format
            )
        elif is_video_compression:
            command = self._build_video_compression_command(input_path, output_path)
        else:
            command = self._build_transcode_command(
                input_path, output_path, target_height
            )
        try:
            process = await asyncio.create_subprocess_exec(
                *command,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
            )
        except FileNotFoundError:
            await self._mark_failed(
                job.id,
                "The backend requires FFmpeg and FFprobe to process uploaded media.",
            )
            return

        failure_message: str | None = None
        try:
            if process.stdout is None:
                raise OSError("FFmpeg progress output is unavailable.")
            while True:
                if stop_event.is_set():
                    await self._stop_transcode_process(process)
                    break
                try:
                    raw_line = await asyncio.wait_for(
                        process.stdout.readline(),
                        timeout=0.5,
                    )
                except TimeoutError:
                    continue
                if not raw_line:
                    break
                key, separator, value = raw_line.decode(errors="replace").strip().partition("=")
                if not separator or key != "out_time_us":
                    continue
                try:
                    elapsed_us = int(value)
                except ValueError:
                    continue

                output_size = output_path.stat().st_size if output_path.exists() else 0
                if (
                    settings.storage_quota_bytes
                    and existing_storage_bytes + output_size > settings.storage_quota_bytes
                ):
                    failure_message = (
                        "Storage quota exceeded. Remove files or increase STORAGE_QUOTA_BYTES."
                    )
                    await self._stop_transcode_process(process)
                    break
                try:
                    free_bytes = storage_disk_free_bytes()
                except OSError:
                    free_bytes = 0
                if free_bytes < _TRANSCODE_DISK_RESERVE_BYTES:
                    failure_message = "The backend ran out of free storage during conversion."
                    await self._stop_transcode_process(process)
                    break
                progress = min(
                    0.99,
                    max(0.0, elapsed_us / (progress_duration_sec * 1_000_000)),
                )
                await self._sync_progress(
                    job.id,
                    {
                        "status": "processing",
                        "downloaded_bytes": output_size,
                        "progress": progress,
                    },
                )
            return_code = await process.wait()
        except OSError:
            await self._stop_transcode_process(process)
            return_code = process.returncode
            failure_message = "FFmpeg could not read or write the video file."

        stop_reason = self._stop_reasons.get(job.id)
        if stop_event.is_set():
            try:
                cleanup_partial_output(output_path)
            except OSError:
                logger.exception("Could not remove partial transcode output for job %s", job.id)
            reason = stop_reason or "cancelled"
            await self._mark_stopped(job.id, reason)
            if reason == "cancelled":
                self._remove_transcode_input(input_path)
            return

        if failure_message is not None or return_code != 0:
            try:
                cleanup_partial_output(output_path)
            except OSError:
                logger.exception("Could not remove partial transcode output for job %s", job.id)
            await self._mark_failed(
                job.id,
                failure_message
                or "FFmpeg could not process this video. It may be damaged or use an unsupported codec.",
            )
            logger.warning(
                "Video transcode failed",
                extra={
                    "event": "media_conversion.failed",
                    "job_id": job.id,
                    "return_code": return_code,
                },
            )
            return

        if not output_path.is_file() or output_path.stat().st_size <= 0:
            await self._mark_failed(
                job.id,
                "FFmpeg completed without producing an output file.",
            )
            return
        await self._mark_completed(job.id, str(output_path))
        self._remove_transcode_input(input_path)

    async def _process_hls_job(
        self, job: DownloadJob, stop_event: threading.Event
    ) -> None:
        selection = self._selection(job)
        library_id = selection.get("sourceLibraryId")
        source_mode = selection.get("sourceMode")
        input_extension = selection.get("inputExtension")
        if (
            not isinstance(library_id, str)
            or not isinstance(input_extension, str)
            or source_mode not in {"library", "uploaded"}
        ):
            await self._mark_failed(job.id, "The HLS streaming request is invalid.")
            return

        try:
            if source_mode == "uploaded":
                input_path = transcode_input_path(
                    job.user_id, job.id, input_extension
                )
            elif job.file_path:
                input_path = Path(job.file_path).resolve(strict=True)
                input_path.relative_to(user_storage_root(job.user_id))
            else:
                if SessionLocal is None:
                    await self._mark_failed(
                        job.id, "The backend database is unavailable."
                    )
                    return
                async with SessionLocal() as session:
                    item = await session.scalar(
                        select(LibraryItem).where(
                            LibraryItem.id == library_id,
                            LibraryItem.user_id == job.user_id,
                            LibraryItem.kind == "video",
                        )
                    )
                    if item is None or not item.file_path:
                        await self._mark_failed(
                            job.id,
                            "The source video is no longer available on the backend.",
                        )
                        return
                    input_path = Path(item.file_path).resolve(strict=True)
                    input_path.relative_to(user_storage_root(job.user_id))
            if not input_path.is_file():
                await self._mark_failed(
                    job.id, "The source video is no longer available."
                )
                return
            input_size = input_path.stat().st_size
            if input_size <= 0:
                await self._mark_failed(job.id, "The source video is empty.")
                return
            if storage_disk_free_bytes() < (input_size * 4) + _TRANSCODE_DISK_RESERVE_BYTES:
                await self._mark_failed(
                    job.id,
                    "The backend does not have enough free storage for adaptive HLS output.",
                )
                return
            output_root = hls_stream_path(job.user_id, library_id)
        except (OSError, StorageError, ValueError) as exc:
            await self._mark_failed(job.id, str(exc))
            return

        try:
            details = await self._probe_video_details(input_path)
        except FileNotFoundError:
            await self._mark_failed(
                job.id, "The backend requires FFmpeg and FFprobe for HLS streaming."
            )
            return
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            logger.warning(
                "Could not inspect HLS source video",
                extra={"event": "hls.probe.failed", "job_id": job.id},
            )
            await self._mark_failed(
                job.id, "The source file is not a valid video supported by FFmpeg."
            )
            return
        duration_sec, source_width, source_height = details
        if duration_sec <= 0 or source_width <= 0 or source_height <= 0:
            await self._mark_failed(
                job.id, "The source video has no readable duration or resolution."
            )
            return

        try:
            if output_root.exists():
                shutil.rmtree(output_root)
            output_root.mkdir(parents=True, exist_ok=True)
        except (OSError, StorageError, ValueError) as exc:
            await self._mark_failed(
                job.id, f"Could not prepare HLS output storage: {exc}"
            )
            return

        renditions = [
            rendition
            for rendition in _HLS_RENDITIONS
            if rendition[0] <= source_height
        ]
        if not renditions:
            renditions = [_HLS_RENDITIONS[0]]
        master_entries: list[tuple[int, int, int, int]] = []
        failure_message: str | None = None
        for index, (height, video_bitrate, audio_bitrate) in enumerate(renditions):
            rendition_dir = output_root / f"{height}p"
            playlist_path = rendition_dir / "index.m3u8"
            try:
                rendition_dir.mkdir(parents=True, exist_ok=True)
                command = self._build_hls_variant_command(
                    input_path,
                    playlist_path,
                    rendition_dir / "segment_%03d.ts",
                    height,
                    video_bitrate,
                    audio_bitrate,
                )
                process = await asyncio.create_subprocess_exec(
                    *command,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=asyncio.subprocess.DEVNULL,
                )
            except FileNotFoundError:
                failure_message = (
                    "The backend requires FFmpeg and FFprobe for HLS streaming."
                )
                break
            except OSError:
                failure_message = "FFmpeg could not start the HLS encoder."
                break

            try:
                if process.stdout is None:
                    raise OSError("FFmpeg progress output is unavailable.")
                while True:
                    if stop_event.is_set():
                        await self._stop_transcode_process(process)
                        break
                    try:
                        raw_line = await asyncio.wait_for(
                            process.stdout.readline(), timeout=0.5
                        )
                    except TimeoutError:
                        continue
                    if not raw_line:
                        break
                    key, separator, value = (
                        raw_line.decode(errors="replace").strip().partition("=")
                    )
                    if not separator or key != "out_time_us":
                        continue
                    try:
                        elapsed_us = int(value)
                    except ValueError:
                        continue
                    output_bytes = self._directory_size(output_root)
                    current_storage_bytes = (
                        await self._get_user_storage_bytes(job.user_id)
                        + hls_stream_size_bytes(job.user_id)
                    )
                    if (
                        settings.storage_quota_bytes
                        and current_storage_bytes > settings.storage_quota_bytes
                    ):
                        failure_message = (
                            "Storage quota exceeded while generating HLS renditions."
                        )
                        await self._stop_transcode_process(process)
                        break
                    if storage_disk_free_bytes() < _TRANSCODE_DISK_RESERVE_BYTES:
                        failure_message = (
                            "The backend ran out of free storage during HLS encoding."
                        )
                        await self._stop_transcode_process(process)
                        break
                    progress = min(
                        0.99,
                        max(
                            0.0,
                            (
                                index
                                + min(
                                    1.0,
                                    elapsed_us / (duration_sec * 1_000_000),
                                )
                            )
                            / len(renditions),
                        ),
                    )
                    await self._sync_progress(
                        job.id,
                        {
                            "status": "processing",
                            "downloaded_bytes": output_bytes,
                            "progress": progress,
                        },
                    )
                return_code = await process.wait()
            except (OSError, StorageError, ValueError):
                await self._stop_transcode_process(process)
                return_code = process.returncode
                failure_message = (
                    "The backend could not read or write HLS stream storage."
                )

            if stop_event.is_set():
                self._remove_hls_output(output_root, job.id)
                reason = self._stop_reasons.get(job.id) or "cancelled"
                await self._mark_stopped(job.id, reason)
                if reason == "cancelled" and source_mode == "uploaded":
                    self._remove_transcode_input(input_path)
                return
            if failure_message is not None or return_code != 0:
                failure_message = failure_message or (
                    "FFmpeg could not create an HLS rendition from this video."
                )
                break
            if not playlist_path.is_file() or not list(rendition_dir.glob("*.ts")):
                failure_message = "FFmpeg did not produce a complete HLS rendition."
                break
            try:
                rendition_width, rendition_height = await self._probe_video_dimensions(
                    rendition_dir / "segment_000.ts"
                )
            except (OSError, ValueError, json.JSONDecodeError, FileNotFoundError):
                failure_message = "The generated HLS rendition could not be inspected."
                break
            master_entries.append(
                (height, rendition_width, rendition_height, video_bitrate + audio_bitrate)
            )

        if failure_message is not None:
            self._remove_hls_output(output_root, job.id)
            await self._mark_failed(job.id, failure_message)
            return

        try:
            master_playlist = output_root / "master.m3u8"
            with master_playlist.open("w", encoding="utf-8", newline="\n") as output:
                output.write("#EXTM3U\n#EXT-X-VERSION:3\n")
                for height, width, actual_height, bandwidth_kbps in master_entries:
                    output.write(
                        f"#EXT-X-STREAM-INF:BANDWIDTH={bandwidth_kbps * 1100},"
                        f"RESOLUTION={width}x{actual_height}\n"
                        f"{height}p/index.m3u8\n"
                    )
        except OSError:
            self._remove_hls_output(output_root, job.id)
            await self._mark_failed(job.id, "Could not write the HLS master playlist.")
            return

        output_bytes = self._directory_size(output_root)
        await self._mark_hls_completed(job.id, duration_sec, output_bytes)
        if source_mode == "uploaded":
            self._remove_transcode_input(input_path)

    @staticmethod
    def _directory_size(directory: Path) -> int:
        return sum(path.stat().st_size for path in directory.rglob("*") if path.is_file())

    @staticmethod
    def _remove_hls_output(directory: Path, job_id: str) -> None:
        try:
            shutil.rmtree(directory, ignore_errors=False)
        except FileNotFoundError:
            return
        except OSError:
            logger.exception(
                "Could not remove incomplete HLS output",
                extra={"event": "hls.cleanup.failed", "job_id": job_id},
            )

    @staticmethod
    async def _probe_video_details(input_path: Path) -> tuple[float, int, int]:
        process = await asyncio.create_subprocess_exec(
            "ffprobe",
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,width,height:format=duration",
            "-of",
            "json",
            str(input_path),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        stdout, _ = await process.communicate()
        if process.returncode != 0:
            raise ValueError("ffprobe rejected the HLS source video.")
        data = json.loads(stdout)
        video_stream = next(
            (
                stream
                for stream in data.get("streams", [])
                if stream.get("codec_type") == "video"
            ),
            None,
        )
        if video_stream is None:
            raise ValueError("ffprobe found no video stream.")
        duration = float(data.get("format", {}).get("duration", 0))
        return duration, int(video_stream.get("width", 0)), int(
            video_stream.get("height", 0)
        )

    @staticmethod
    async def _probe_video_dimensions(input_path: Path) -> tuple[int, int]:
        process = await asyncio.create_subprocess_exec(
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height",
            "-of",
            "json",
            str(input_path),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        stdout, _ = await process.communicate()
        if process.returncode != 0:
            raise ValueError("ffprobe rejected an HLS segment.")
        data = json.loads(stdout)
        stream = data.get("streams", [{}])[0]
        return int(stream["width"]), int(stream["height"])

    @staticmethod
    def _build_hls_variant_command(
        input_path: Path,
        playlist_path: Path,
        segment_pattern: Path,
        height: int,
        video_bitrate: int,
        audio_bitrate: int,
    ) -> list[str]:
        scale_filter = f"scale=-2:min({height}\\,ih):flags=lanczos"
        return [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-i",
            str(input_path),
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-vf",
            scale_filter,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-b:v",
            f"{video_bitrate}k",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            f"{audio_bitrate}k",
            "-f",
            "hls",
            "-hls_time",
            "6",
            "-hls_playlist_type",
            "vod",
            "-hls_segment_filename",
            str(segment_pattern),
            "-progress",
            "pipe:1",
            "-nostats",
            str(playlist_path),
        ]

    @staticmethod
    async def _probe_video_duration(input_path: Path) -> int:
        process = await asyncio.create_subprocess_exec(
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "format=duration",
            "-of",
            "json",
            str(input_path),
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        stdout, _ = await process.communicate()
        if process.returncode != 0:
            raise ValueError("ffprobe rejected the uploaded media.")
        data = json.loads(stdout)
        duration = float(data.get("format", {}).get("duration", 0))
        return int(round(duration))

    @staticmethod
    def _build_transcode_command(
        input_path: Path, output_path: Path, target_height: int
    ) -> list[str]:
        scale_filter = f"scale=-2:min({target_height}\\,ih):flags=lanczos"
        return [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-i",
            str(input_path),
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-vf",
            scale_filter,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            "23",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            "192k",
            "-movflags",
            "+faststart",
            "-progress",
            "pipe:1",
            "-nostats",
            str(output_path),
        ]

    @staticmethod
    def _build_video_compression_command(
        input_path: Path, output_path: Path
    ) -> list[str]:
        return [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-i",
            str(input_path),
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-c:v",
            "libx264",
            "-crf",
            "28",
            "-preset",
            "medium",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-movflags",
            "+faststart",
            "-progress",
            "pipe:1",
            "-nostats",
            str(output_path),
        ]

    @staticmethod
    def _build_gif_conversion_command(
        input_path: Path,
        output_path: Path,
        start_time_sec: float,
        clip_duration_sec: float,
    ) -> list[str]:
        filter_graph = (
            "[0:v]fps=12,scale=w='min(480,iw)':h=-1:flags=lanczos,"
            "split[s0][s1];[s0]palettegen=stats_mode=diff[p];"
            "[s1][p]paletteuse=dither=bayer[v]"
        )
        return [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-ss",
            f"{start_time_sec:.3f}",
            "-i",
            str(input_path),
            "-t",
            f"{clip_duration_sec:.3f}",
            "-filter_complex",
            filter_graph,
            "-map",
            "[v]",
            "-frames:v",
            "120",
            "-loop",
            "0",
            "-an",
            "-progress",
            "pipe:1",
            "-nostats",
            str(output_path),
        ]

    @staticmethod
    def _build_audio_extraction_command(
        input_path: Path, output_path: Path, output_format: str
    ) -> list[str]:
        codec_options = {
            "mp3": ["-c:a", "libmp3lame", "-q:a", "0"],
            "aac": ["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"],
            "wav": ["-c:a", "pcm_s16le"],
            "flac": ["-c:a", "flac"],
            "ogg": ["-c:a", "libvorbis", "-q:a", "5"],
        }
        if output_format not in codec_options:
            raise ValueError("Unsupported audio extraction format.")
        return [
            "ffmpeg",
            "-y",
            "-v",
            "error",
            "-i",
            str(input_path),
            "-map",
            "0:a:0",
            "-vn",
            *codec_options[output_format],
            "-progress",
            "pipe:1",
            "-nostats",
            str(output_path),
        ]

    @staticmethod
    async def _stop_transcode_process(process: asyncio.subprocess.Process) -> None:
        if process.returncode is not None:
            return
        try:
            process.terminate()
        except ProcessLookupError:
            return
        try:
            await asyncio.wait_for(process.wait(), timeout=10)
        except TimeoutError:
            process.kill()
            await process.wait()

    @staticmethod
    def _remove_transcode_input(input_path: Path) -> None:
        try:
            input_path.unlink(missing_ok=True)
            input_path.parent.rmdir()
        except OSError:
            logger.exception("Could not remove uploaded transcode source %s", input_path)

    @staticmethod
    def _download_sync(ydl_opts: dict[str, Any], source_url: str) -> str | None:
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(source_url, download=True)
            if isinstance(info, dict):
                filepath = info.get("filepath")
                if isinstance(filepath, str):
                    return filepath
            return None

    async def _sync_progress_loop(
        self, job_id: str, updates: asyncio.Queue[dict[str, Any] | None]
    ) -> None:
        while True:
            payload = await updates.get()
            if payload is None:
                return
            for attempt in range(3):
                try:
                    await self._sync_progress(job_id, payload)
                    break
                except SQLAlchemyError:
                    if attempt == 2:
                        logger.exception(
                            "Progress update could not be persisted for download job %s",
                            job_id,
                        )
                    else:
                        await asyncio.sleep(0.1 * (2**attempt))

    def _build_output_path(self, job: DownloadJob) -> Path:
        base_dir = resolve_destination(job.user_id, job.destination)
        base_name = safe_filename(job.filename, job.title)
        extension = job.extension.lower().lstrip(".") if job.extension else "mp4"
        if not extension.isascii() or not extension.isalnum() or len(extension) > 10:
            extension = "mp4"
        job_suffix = re.sub(r"[^A-Za-z0-9]", "", job.id)[:8] or "download"
        selection = self._selection(job)
        if (
            (
                job.kind == "audio"
                and selection.get("operation") != "audio-extraction"
            )
            or selection.get("mode") == "video+audio"
            or selection.get("customFormatId")
        ):
            return base_dir / f"{base_name}-{job_suffix}.%(ext)s"
        return base_dir / f"{base_name}-{job_suffix}.{extension}"

    def _final_output_path(self, requested_path: Path, job: DownloadJob) -> Path:
        if job.kind == "audio":
            audio_ext = self._preferred_audio_codec(job.extension)
            return requested_path.with_suffix(f".{audio_ext}")
        selection = self._selection(job)
        if selection.get("mode") == "video+audio":
            container = str(selection.get("container") or "mp4").lower()
            if container not in {"mp4", "webm"}:
                container = "mp4"
            return requested_path.with_suffix(f".{container}")
        return requested_path

    def _preferred_audio_codec(self, extension: str | None) -> str:
        if extension in {"mp3", "wav", "flac", "m4a", "opus"}:
            return extension
        return "mp3"

    @staticmethod
    def _selection(job: DownloadJob) -> dict[str, Any]:
        if not job.selection_json:
            return {}
        try:
            selection = json.loads(job.selection_json)
        except json.JSONDecodeError:
            return {}
        return selection if isinstance(selection, dict) else {}

    def _pick_format(self, job: DownloadJob) -> str:
        selection = self._selection(job)
        fallback = self._preset_format(selection)
        custom_format_id = selection.get("customFormatId")
        if custom_format_id is not None:
            if not isinstance(custom_format_id, str) or not re.fullmatch(
                r"[A-Za-z0-9._+-]{1,128}", custom_format_id
            ):
                raise ValueError("The selected media format is invalid.")
            return fallback if custom_format_id == "best" else f"{custom_format_id}/{fallback}"

        return fallback

    @staticmethod
    def _format_sort(job: DownloadJob) -> list[str] | None:
        selection = DownloadWorker._selection(job)
        if (
            job.kind != "video"
            or selection.get("mode") == "audio"
            or str(selection.get("container") or "mp4").lower() != "mp4"
        ):
            return None
        return ["vcodec:h264", "acodec:aac", "ext:mp4:m4a", "res", "fps"]

    @staticmethod
    def _preset_format(selection: dict[str, Any]) -> str:
        mode = str(selection.get("mode") or "video")
        if mode == "audio":
            return "bestaudio/best"

        quality = str(selection.get("videoQuality") or "best")
        height_filter = (
            f"[height<={quality.removesuffix('p')}]"
            if quality in {"2160p", "1440p", "1080p", "720p", "480p", "360p"}
            else ""
        )
        width_filter = (
            f"[width<={quality.removesuffix('p')}]"
            if quality in {"2160p", "1440p", "1080p", "720p", "480p", "360p"}
            else ""
        )
        if not height_filter:
            return "bestvideo/best" if mode == "video" else "bestvideo+bestaudio/best"
        if mode == "video":
            return (
                f"bestvideo{height_filter}/bestvideo{width_filter}"
                f"/best{height_filter}/best{width_filter}/bestvideo/best"
            )
        if mode == "video+audio":
            return (
                f"bestvideo{height_filter}+bestaudio/"
                f"bestvideo{width_filter}+bestaudio/"
                f"best{height_filter}/best{width_filter}/bestvideo+bestaudio/best"
            )
        if quality in {"2160p", "1440p", "1080p", "720p", "480p", "360p"}:
            return (
                f"bestvideo{height_filter}+bestaudio/"
                f"bestvideo{width_filter}+bestaudio/"
                f"best{height_filter}/best{width_filter}/bestvideo+bestaudio/best"
            )
        return "bestvideo+bestaudio/best"

    async def _sync_progress(self, job_id: str, payload: dict[str, Any]) -> None:
        if SessionLocal is None:
            return

        async with SessionLocal() as session:
            result = await session.execute(select(DownloadJob).where(DownloadJob.id == job_id))
            job = result.scalar_one_or_none()
            if job is None:
                return

            if job.status in {"cancelled", "paused", "failed", "completed"}:
                return

            if "status" in payload and payload["status"]:
                job.status = str(payload["status"])
            if "downloaded_bytes" in payload:
                job.downloaded_bytes = int(payload["downloaded_bytes"] or 0)
            if "total_bytes" in payload:
                if payload["total_bytes"] is not None:
                    job.total_bytes = int(payload["total_bytes"])
            if "speed_bps" in payload:
                job.speed_bps = int(payload["speed_bps"] or 0)
            if "eta_sec" in payload:
                job.eta_sec = int(payload["eta_sec"] or 0)
            if "progress" in payload:
                job.progress = float(payload["progress"] or 0.0)
            await session.commit()

    async def _mark_retry_queued(self, job_id: str, message: str) -> None:
        if SessionLocal is None:
            return

        async with SessionLocal() as session:
            job = await session.get(DownloadJob, job_id)
            if job is None or job.status in {"cancelled", "paused", "completed"}:
                return
            job.status = "queued"
            job.error = f"Retry scheduled after: {message}"
            job.progress = 0.0
            job.downloaded_bytes = 0
            job.total_bytes = None
            job.speed_bps = 0
            job.eta_sec = 0
            job.completed_at = None
            await session.commit()

    async def _mark_stopped(self, job_id: str, reason: str) -> None:
        if SessionLocal is None:
            return

        async with SessionLocal() as session:
            job = await session.get(DownloadJob, job_id)
            if job is None:
                return

            expected_statuses = {"downloading", "processing", reason}
            if reason == "paused" and job.status == "queued":
                job.attempt_count = max(0, job.attempt_count - 1)
                await session.commit()
                logger.info(
                    "Download stopped",
                    extra={"event": "download.job.stopped", "job_id": job_id, "reason": reason},
                )
                return
            if reason == "queued" and job.status == "queued":
                return
            if job.status not in expected_statuses:
                return

            was_running = job.status in {"downloading", "processing"}
            job.status = reason
            job.progress = 0.0
            job.downloaded_bytes = 0
            job.total_bytes = None
            job.speed_bps = 0
            job.eta_sec = 0
            job.error = None
            if reason == "cancelled":
                job.completed_at = datetime.now(timezone.utc)
            else:
                if was_running:
                    job.attempt_count = max(0, job.attempt_count - 1)
                job.completed_at = None
            await session.commit()
            logger.info(
                "Download stopped",
                extra={"event": "download.job.stopped", "job_id": job_id, "reason": reason},
            )

    async def _mark_failed(self, job_id: str, message: str) -> None:
        if SessionLocal is None:
            return

        async with SessionLocal() as session:
            result = await session.execute(select(DownloadJob).where(DownloadJob.id == job_id))
            job = result.scalar_one_or_none()
            if job is None:
                return
            job.status = "failed"
            job.progress = 1.0 if job.downloaded_bytes else 0.0
            job.error = message
            job.completed_at = datetime.now(timezone.utc)

            job.file_path = None
            history = await session.get(HistoryItem, f"hist_{job.id}")
            history_values = {
                "user_id": job.user_id,
                "title": job.title,
                "creator": job.creator,
                "source_url": job.source_url,
                "thumbnail_url": job.thumbnail_url,
                "kind": job.kind,
                "status": "failed",
                "extension": job.extension,
                "quality_label": job.quality_label,
                "duration_sec": job.duration_sec,
                "size_bytes": None,
                "file_path": None,
                "error": message,
                "timestamp": datetime.now(timezone.utc),
            }
            if history is None:
                history = HistoryItem(id=f"hist_{job.id}", **history_values)
                session.add(history)
            else:
                for key, value in history_values.items():
                    setattr(history, key, value)
            await session.commit()
            logger.error(
                "Download job failed",
                extra={"event": "download.job.failed", "job_id": job_id},
            )

    async def _mark_hls_completed(
        self, job_id: str, duration_sec: float, output_bytes: int
    ) -> None:
        if SessionLocal is None:
            return
        async with SessionLocal() as session:
            job = await session.get(DownloadJob, job_id)
            if job is None or job.status in {"cancelled", "paused", "failed"}:
                return
            job.status = "completed"
            job.progress = 1.0
            job.duration_sec = round(duration_sec)
            job.downloaded_bytes = output_bytes
            job.total_bytes = output_bytes
            job.speed_bps = 0
            job.eta_sec = 0
            job.file_path = None
            job.completed_at = datetime.now(timezone.utc)
            job.error = None
            await session.commit()
            logger.info(
                "HLS stream prepared",
                extra={
                    "event": "hls.job.completed",
                    "job_id": job_id,
                    "output_bytes": output_bytes,
                },
            )

    async def _mark_completed(self, job_id: str, output_path: str) -> None:
        if SessionLocal is None:
            return

        thumbnail_status: str | None = None
        thumbnail_duration_sec: int | None = None
        thumbnail_user_id: str | None = None
        async with SessionLocal() as session:
            job = await session.get(DownloadJob, job_id)
            if job is None:
                Path(output_path).unlink(missing_ok=True)
                return
            if job.kind == "video":
                thumbnail_user_id = job.user_id
        if thumbnail_user_id is not None:
            try:
                thumbnail_duration_sec = await self._generate_video_thumbnail_files(
                    thumbnail_user_id,
                    f"lib_{job_id}",
                    Path(output_path),
                )
                thumbnail_status = "ready"
            except (OSError, StorageError, ValueError, json.JSONDecodeError) as exc:
                thumbnail_status = "failed"
                logger.warning(
                    "Could not generate video thumbnails",
                    extra={
                        "event": "video.thumbnails.failed",
                        "library_id": f"lib_{job_id}",
                        "error_type": type(exc).__name__,
                    },
                )

        async with SessionLocal() as session:
            result = await session.execute(select(DownloadJob).where(DownloadJob.id == job_id))
            job = result.scalar_one_or_none()
            if job is None:
                Path(output_path).unlink(missing_ok=True)
                if thumbnail_user_id is not None:
                    self._remove_video_thumbnail_files(
                        thumbnail_user_id,
                        f"lib_{job_id}",
                    )
                return

            job.status = "completed"
            job.progress = 1.0
            job.file_path = output_path
            job.extension = Path(output_path).suffix.lstrip(".") or job.extension
            job.completed_at = datetime.now(timezone.utc)
            job.error = None

            path = Path(output_path)
            size_bytes = path.stat().st_size if path.exists() else 0
            job.total_bytes = size_bytes
            job.downloaded_bytes = size_bytes

            library = await session.get(LibraryItem, f"lib_{job.id}")
            library_values = {
                "user_id": job.user_id,
                "title": job.title,
                "creator": job.creator,
                "filename": path.name,
                "source_url": job.source_url,
                "thumbnail_url": job.thumbnail_url,
                "file_path": str(path),
                "kind": job.kind,
                "extension": path.suffix.lstrip("."),
                "quality_label": job.quality_label,
                "size_bytes": size_bytes,
                "duration_sec": thumbnail_duration_sec or job.duration_sec,
                "thumbnail_generation_status": thumbnail_status,
                "downloaded_at": datetime.now(timezone.utc),
            }
            if library is None:
                library = LibraryItem(id=f"lib_{job.id}", **library_values)
                session.add(library)
            else:
                for key, value in library_values.items():
                    setattr(library, key, value)
            history = await session.get(HistoryItem, f"hist_{job.id}")
            history_values = {
                "user_id": job.user_id,
                "title": job.title,
                "creator": job.creator,
                "source_url": job.source_url,
                "thumbnail_url": job.thumbnail_url,
                "kind": job.kind,
                "status": "completed",
                "extension": path.suffix.lstrip("."),
                "quality_label": job.quality_label,
                "duration_sec": job.duration_sec,
                "size_bytes": size_bytes,
                "file_path": str(path),
                "error": None,
                "timestamp": datetime.now(timezone.utc),
            }
            if history is None:
                history = HistoryItem(id=f"hist_{job.id}", **history_values)
                session.add(history)
            else:
                for key, value in history_values.items():
                    setattr(history, key, value)
            await session.commit()
            logger.info(
                "Download job completed",
                extra={
                    "event": "download.job.completed",
                    "job_id": job_id,
                    "file_size_bytes": size_bytes,
                },
            )

    async def _get_user_storage_bytes(self, user_id: str) -> int:
        if SessionLocal is None:
            return 0
        async with SessionLocal() as session:
            result = await session.execute(
                select(func.coalesce(func.sum(LibraryItem.size_bytes), 0)).where(
                    LibraryItem.user_id == user_id,
                    LibraryItem.file_path != "",
                )
            )
            return int(result.scalar_one())

    def health_status(self) -> dict[str, int | bool]:
        return {
            "running": self._task is not None and not self._task.done(),
            "queued_jobs": len(self._queued_ids),
            "active_jobs": len(self._active_events),
        }


_download_worker = DownloadWorker()


async def start_download_worker() -> None:
    await _download_worker.start()


async def stop_download_worker() -> None:
    await _download_worker.stop()


def download_worker_status() -> dict[str, int | bool]:
    return _download_worker.health_status()


async def queue_download_job(job_id: str) -> None:
    await _download_worker.enqueue(job_id)


async def queue_video_thumbnail(library_id: str) -> None:
    await _download_worker.enqueue_video_thumbnail(library_id)


def stop_download_job(job_id: str, reason: str) -> None:
    _download_worker.request_stop(job_id, reason)
