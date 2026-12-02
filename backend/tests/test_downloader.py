import asyncio
import json
from pathlib import Path
import shutil
import subprocess
import threading
import time
from uuid import uuid4

import pytest
import yt_dlp
from sqlalchemy import select
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.database.base import Base
from app.database.models import DownloadJob, HistoryItem, LibraryItem, User
from app.services.downloader import DownloadWorker
from app.services.storage import (
    hls_stream_path,
    transcode_input_path,
    user_storage_root,
    video_thumbnail_source_path,
)


def test_output_path_uses_user_root_safe_filename_and_job_suffix(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.services.storage.settings.storage_path", str(tmp_path))
    job = DownloadJob(
        id="job-1234",
        user_id="user-1",
        title="Unsafe: title",
        filename="Custom title.mp4",
        destination="~/Downloads/Astrid/Video",
        extension="mp4",
    )

    output_path = DownloadWorker()._build_output_path(job)

    assert output_path == (
        tmp_path / "user-1" / "Downloads" / "Astrid" / "Video" / "Custom title-job1234.mp4"
    )


def test_transcode_command_preserves_aspect_ratio_and_does_not_upscale() -> None:
    command = DownloadWorker._build_transcode_command(
        Path("source.mp4"),
        Path("converted.mp4"),
        720,
    )

    assert command[command.index("-vf") + 1] == r"scale=-2:min(720\,ih):flags=lanczos"
    assert command[command.index("-map") + 1] == "0:v:0"
    assert "libx264" in command
    assert "aac" in command
    assert command[-1] == "converted.mp4"


@pytest.mark.parametrize(
    ("output_format", "output_extension", "audio_codec"),
    [
        ("mp3", "mp3", "libmp3lame"),
        ("aac", "m4a", "aac"),
        ("wav", "wav", "pcm_s16le"),
        ("flac", "flac", "flac"),
        ("ogg", "ogg", "libvorbis"),
    ],
)
def test_audio_extraction_command_processes_only_the_audio_stream(
    output_format: str, output_extension: str, audio_codec: str
) -> None:
    command = DownloadWorker._build_audio_extraction_command(
        Path("source.mp4"),
        Path(f"extracted.{output_extension}"),
        output_format,
    )

    assert command[command.index("-map") + 1] == "0:a:0"
    assert "-vn" in command
    assert command[command.index("-c:a") + 1] == audio_codec
    assert "-c:v" not in command
    assert "-vf" not in command


def test_hls_worker_generates_bounded_renditions_without_creating_library_history(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if not ffmpeg or not ffprobe:
        pytest.skip("FFmpeg and FFprobe are required for the HLS integration test.")

    storage_path = tmp_path / "storage"
    monkeypatch.setattr("app.services.downloader.settings.storage_path", str(storage_path))
    monkeypatch.setattr("app.services.downloader.settings.storage_quota_bytes", 0)
    monkeypatch.setattr(
        "app.services.downloader.storage_disk_free_bytes",
        lambda: 10_000_000_000,
    )
    source_path = user_storage_root("user-hls") / "Downloads" / "source.mp4"
    source_path.parent.mkdir(parents=True)
    subprocess.run(
        [
            ffmpeg,
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "color=c=black:s=640x480:r=24",
            "-t",
            "2",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            str(source_path),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    async def run_worker() -> None:
        engine = create_async_engine(
            f"sqlite+aiosqlite:///{tmp_path / 'hls-worker.db'}"
        )
        try:
            async with engine.begin() as connection:
                await connection.run_sync(Base.metadata.create_all)
            sessions = async_sessionmaker(engine, expire_on_commit=False)
            monkeypatch.setattr("app.services.downloader.SessionLocal", sessions)
            job_id = str(uuid4())
            library_id = "lib_hls-video"
            async with sessions() as session:
                session.add(User(id="user-hls", email=None))
                job = DownloadJob(
                    id=job_id,
                    user_id="user-hls",
                    source_url="https://example.com/video",
                    title="Adaptive video",
                    creator="Creator",
                    kind="video",
                    extension="m3u8",
                    quality_label="Adaptive HLS",
                    destination="",
                    selection_json=json.dumps(
                        {
                            "operation": "hls-streaming",
                            "sourceLibraryId": library_id,
                            "sourceMode": "library",
                            "inputExtension": "mp4",
                        }
                    ),
                    status="processing",
                    file_path=str(source_path),
                )
                session.add(job)
                await session.commit()

            worker = DownloadWorker()
            await worker._process_hls_job(job, threading.Event())

            async with sessions() as session:
                completed_job = await session.get(DownloadJob, job_id)
                assert completed_job is not None
                assert completed_job.status == "completed"
                assert completed_job.progress == 1
                assert completed_job.file_path is None
                assert completed_job.downloaded_bytes > 0
                assert await session.get(LibraryItem, library_id) is None
                assert (
                    await session.execute(select(HistoryItem))
                ).scalars().all() == []

            stream_root = hls_stream_path("user-hls", library_id)
            master_playlist = (stream_root / "master.m3u8").read_text(
                encoding="utf-8"
            )
            assert "360p/index.m3u8" in master_playlist
            assert "480p/index.m3u8" in master_playlist
            assert not (stream_root / "720p").exists()
            for expected_height in (360, 480):
                rendition = stream_root / f"{expected_height}p"
                assert (rendition / "index.m3u8").is_file()
                segments = list(rendition.glob("*.ts"))
                assert segments
                _, actual_height = await worker._probe_video_dimensions(segments[0])
                assert actual_height <= expected_height
        finally:
            await engine.dispose()

    asyncio.run(run_worker())


def test_video_plus_audio_selection_requires_audio_and_uses_the_selected_container(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr("app.services.storage.settings.storage_path", str(tmp_path))
    job = DownloadJob(
        id="job-av",
        user_id="user-1",
        title="Video with sound",
        filename=None,
        destination="~/Downloads",
        kind="video",
        extension="webm",
        selection_json=json.dumps(
            {"mode": "video+audio", "videoQuality": "1080p", "container": "webm"}
        ),
    )
    worker = DownloadWorker()

    assert worker._pick_format(job) == (
        "bestvideo[height<=1080]+bestaudio/"
        "bestvideo[width<=1080]+bestaudio/"
        "best[height<=1080]/best[width<=1080]/bestvideo+bestaudio/best"
    )
    output_path = worker._build_output_path(job)
    assert output_path.suffix == ".%(ext)s"
    assert worker._final_output_path(output_path, job).suffix == ".webm"


@pytest.mark.parametrize("format_id", ["137", "137+140", "hls-720"])
def test_custom_format_selection_is_used_by_the_downloader(format_id: str) -> None:
    job = DownloadJob(
        id="job-custom",
        user_id="user-1",
        title="Custom format",
        destination=".",
        kind="video",
        selection_json=json.dumps(
            {"mode": "video+audio", "customFormatId": format_id}
        ),
    )

    assert DownloadWorker()._pick_format(job) == (
        f"{format_id}/bestvideo+bestaudio/best"
    )


def test_video_only_mode_falls_back_to_muxed_sources() -> None:
    job = DownloadJob(
        id="job-muxed",
        user_id="user-1",
        title="Muxed video",
        destination=".",
        kind="video",
        selection_json=json.dumps({"mode": "video", "videoQuality": "best"}),
    )
    formats = [
        {
            "format_id": "muxed",
            "ext": "mp4",
            "url": "https://example.com/video",
            "width": 720,
            "height": 1280,
            "vcodec": "h264",
            "acodec": "aac",
        },
    ]

    with yt_dlp.YoutubeDL({"quiet": True}) as ydl:
        selected = list(
            ydl.build_format_selector(DownloadWorker()._pick_format(job))(
                {"formats": formats, "incomplete": True}
            )
        )

    assert selected[0]["format_id"] == "muxed"


def test_mp4_download_prefers_phone_friendly_h264_and_aac_formats() -> None:
    job = DownloadJob(
        id="job-compatible",
        user_id="user-1",
        title="Compatible reel",
        destination=".",
        kind="video",
        selection_json=json.dumps(
            {"mode": "video+audio", "container": "mp4"}
        ),
    )
    formats = [
        {
            "format_id": "av1",
            "ext": "mp4",
            "url": "https://example.com/av1",
            "width": 1080,
            "height": 1920,
            "fps": 60,
            "vcodec": "av01.0.08M.08",
            "acodec": "none",
        },
        {
            "format_id": "h264",
            "ext": "mp4",
            "url": "https://example.com/h264",
            "width": 1080,
            "height": 1920,
            "fps": 30,
            "vcodec": "avc1.640028",
            "acodec": "none",
        },
        {
            "format_id": "audio",
            "ext": "m4a",
            "url": "https://example.com/audio",
            "vcodec": "none",
            "acodec": "mp4a.40.2",
        },
    ]

    sort_options = DownloadWorker._format_sort(job)
    assert sort_options is not None
    with yt_dlp.YoutubeDL({"quiet": True, "format_sort": sort_options}) as ydl:
        selected = list(
            ydl.build_format_selector(DownloadWorker()._pick_format(job))(
                {"formats": formats, "incomplete": True}
            )
        )

    assert selected[0]["format_id"] == "h264+audio"


def test_custom_format_selection_rejects_format_expressions() -> None:
    job = DownloadJob(
        id="job-invalid-custom",
        user_id="user-1",
        title="Invalid custom format",
        destination=".",
        kind="video",
        selection_json=json.dumps(
            {"mode": "video+audio", "customFormatId": "137/best"}
        ),
    )

    with pytest.raises(ValueError, match="selected media format is invalid"):
        DownloadWorker()._pick_format(job)


@pytest.mark.parametrize(
    ("mode", "expected_format"),
    [
        ("video", "portrait-video"),
        ("video+audio", "portrait-video+audio"),
    ],
)
def test_video_format_selection_accepts_portrait_video(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    mode: str,
    expected_format: str,
) -> None:
    monkeypatch.setattr("app.services.storage.settings.storage_path", str(tmp_path))
    job = DownloadJob(
        id="job-portrait",
        user_id="user-1",
        title="Portrait reel",
        filename=None,
        destination="~/Downloads",
        kind="video",
        extension="mp4",
        selection_json=json.dumps(
            {"mode": mode, "videoQuality": "1080p", "container": "mp4"}
        ),
    )
    formats = [
        {
            "format_id": "portrait-video",
            "ext": "mp4",
            "url": "https://example.com/video",
            "width": 1080,
            "height": 1920,
            "vcodec": "av01",
            "acodec": "none",
        },
        {
            "format_id": "audio",
            "ext": "m4a",
            "url": "https://example.com/audio",
            "vcodec": "none",
            "acodec": "mp4a",
        },
    ]

    with yt_dlp.YoutubeDL({"quiet": True}) as ydl:
        selected = list(
            ydl.build_format_selector(DownloadWorker()._pick_format(job))(
                {"formats": formats, "incomplete": True}
            )
        )

    assert selected[0]["format_id"] == expected_format


@pytest.mark.parametrize("audio_format", ["m4a", "mp3", "wav", "flac"])
def test_audio_selection_uses_a_source_aware_temporary_extension(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, audio_format: str
) -> None:
    monkeypatch.setattr("app.services.storage.settings.storage_path", str(tmp_path))
    job = DownloadJob(
        id="job-audio",
        user_id="user-1",
        title="Audio track",
        filename=None,
        destination="~/Downloads",
        kind="audio",
        extension=audio_format,
        selection_json=json.dumps({"mode": "audio", "audioFormat": audio_format}),
    )
    worker = DownloadWorker()

    assert worker._pick_format(job) == "bestaudio/best"
    output_path = worker._build_output_path(job)
    assert output_path.suffix == ".%(ext)s"
    assert worker._final_output_path(output_path, job).suffix == f".{audio_format}"


def test_download_sync_returns_the_postprocessed_output_path(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    class FakeYoutubeDL:
        def __init__(self, options: dict) -> None:
            self.options = options

        def __enter__(self) -> "FakeYoutubeDL":
            return self

        def __exit__(self, *args: object) -> None:
            return None

        def extract_info(self, url: str, download: bool) -> dict:
            assert url == "https://example.com/audio"
            assert download is True
            return {"filepath": "C:\\media\\audio.mp3"}

    monkeypatch.setattr("app.services.downloader.yt_dlp.YoutubeDL", FakeYoutubeDL)

    output_path = DownloadWorker._download_sync({}, "https://example.com/audio")

    assert output_path == "C:\\media\\audio.mp3"


@pytest.mark.asyncio
async def test_download_worker_queue_accepts_jobs() -> None:
    worker = DownloadWorker()

    await worker.enqueue("job-123")

    assert await worker._queue.get() == "job-123"


@pytest.mark.asyncio
async def test_mark_completed_persists_actual_file_path_and_size(
    tmp_path, monkeypatch: pytest.MonkeyPatch
) -> None:
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'test.db'}")
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr("app.services.downloader.SessionLocal", sessions)

    async with sessions() as session:
        session.add(User(id="user-1", email=None))
        session.add(
            DownloadJob(
                id="job-1",
                user_id="user-1",
                source_url="https://example.com/video",
                title="A video",
                creator="Creator",
                destination="~/Downloads/Astrid/Video",
                status="processing",
                extension="mp4",
                kind="video",
                quality_label="1080p",
            )
        )
        await session.commit()

    media_file = tmp_path / "video-job-1.mp4"
    media_file.write_bytes(b"persisted media")
    worker = DownloadWorker()
    await worker._mark_failed("job-1", "temporary network error")
    await worker._mark_completed("job-1", str(media_file))

    async with sessions() as session:
        job = await session.get(DownloadJob, "job-1")
        library = await session.get(LibraryItem, "lib_job-1")
        history = await session.get(HistoryItem, "hist_job-1")

        assert job is not None
        assert job.status == "completed"
        assert job.file_path == str(media_file)
        assert job.total_bytes == len(b"persisted media")
        assert library is not None
        assert library.file_path == str(media_file)
        assert library.size_bytes == len(b"persisted media")
        assert history is not None
        assert history.status == "completed"
        assert history.size_bytes == len(b"persisted media")

    await engine.dispose()


@pytest.mark.asyncio
async def test_worker_generates_device_only_video_thumbnails_from_temporary_upload(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    engine, sessions = await _create_worker_database(tmp_path, monkeypatch)
    monkeypatch.setattr("app.services.storage.settings.storage_path", str(tmp_path / "storage"))
    library_id = f"lib_{uuid4()}"
    source_path = video_thumbnail_source_path("user-1", library_id)
    source_path.parent.mkdir(parents=True, exist_ok=True)
    source_path.write_bytes(b"uploaded-video")
    async with sessions() as session:
        session.add(
            LibraryItem(
                id=library_id,
                user_id="user-1",
                title="Device-only video",
                creator="Creator",
                filename="saved.mp4",
                source_url="https://example.com/video",
                file_path="",
                kind="video",
                extension="mp4",
                quality_label="best",
                size_bytes=len(b"uploaded-video"),
                thumbnail_generation_status="pending",
            )
        )
        await session.commit()

    worker = DownloadWorker()
    generated_sources: list[Path] = []

    async def generate(user_id: str, item_id: str, video_path: Path) -> int:
        assert user_id == "user-1"
        assert item_id == library_id
        generated_sources.append(video_path)
        return 12

    monkeypatch.setattr(worker, "_generate_video_thumbnail_files", generate)
    await worker._process_video_thumbnails(library_id)

    async with sessions() as session:
        item = await session.get(LibraryItem, library_id)
        assert item is not None
        assert item.thumbnail_generation_status == "ready"
        assert item.duration_sec == 12
    assert generated_sources == [source_path]
    assert not source_path.exists()
    await engine.dispose()


async def _create_worker_database(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    engine = create_async_engine(f"sqlite+aiosqlite:///{tmp_path / 'worker.db'}")
    async with engine.begin() as connection:
        await connection.run_sync(Base.metadata.create_all)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    monkeypatch.setattr("app.services.downloader.SessionLocal", sessions)
    async with sessions() as session:
        session.add(User(id="user-1", email=None))
        await session.commit()
    return engine, sessions


@pytest.mark.asyncio
async def test_worker_transcodes_uploaded_video_and_records_the_result(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if not ffmpeg or not ffprobe:
        pytest.skip("FFmpeg and FFprobe are required for this integration test.")

    engine, sessions = await _create_worker_database(tmp_path, monkeypatch)
    storage_path = tmp_path / "storage"
    monkeypatch.setattr("app.services.storage.settings.storage_path", str(storage_path))
    monkeypatch.setattr(
        "app.services.downloader.storage_disk_free_bytes",
        lambda: 10_000_000_000,
    )
    job_id = str(uuid4())
    input_path = transcode_input_path("user-1", job_id, "mp4")
    input_path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            ffmpeg,
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=1280x720:rate=30",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=1000:sample_rate=48000",
            "-t",
            "2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(input_path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    async with sessions() as session:
        session.add(
            DownloadJob(
                id=job_id,
                user_id="user-1",
                source_url="",
                title="Test clip",
                creator="Uploaded video",
                duration_sec=0,
                destination=".",
                filename="Test clip",
                selection_json=json.dumps(
                    {
                        "mode": "video",
                        "videoQuality": "360p",
                        "audioFormat": "best",
                        "container": "mp4",
                        "operation": "video-transcode",
                        "targetHeight": 360,
                        "inputExtension": "mp4",
                    }
                ),
                status="queued",
                extension="mp4",
                kind="video",
                quality_label="360p",
            )
        )
        await session.commit()

    await DownloadWorker()._process_job(job_id)

    async with sessions() as session:
        job = await session.get(DownloadJob, job_id)
        library_item = await session.get(LibraryItem, f"lib_{job_id}")
        assert job is not None
        assert job.status == "completed"
        assert job.duration_sec == 2
        assert job.progress == 1.0
        assert job.file_path is not None
        assert library_item is not None
        assert library_item.quality_label == "360p"
        output_path = Path(job.file_path)

    output_probe = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=width,height",
            "-of",
            "json",
            str(output_path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    dimensions = json.loads(output_probe.stdout)["streams"][0]
    assert (dimensions["width"], dimensions["height"]) == (640, 360)
    assert not input_path.exists()
    await engine.dispose()


@pytest.mark.asyncio
async def test_worker_compresses_video_and_preserves_its_resolution(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if not ffmpeg or not ffprobe:
        pytest.skip("FFmpeg and FFprobe are required for this integration test.")

    engine, sessions = await _create_worker_database(tmp_path, monkeypatch)
    storage_path = tmp_path / "storage"
    monkeypatch.setattr("app.services.storage.settings.storage_path", str(storage_path))
    monkeypatch.setattr(
        "app.services.downloader.storage_disk_free_bytes",
        lambda: 10_000_000_000,
    )
    job_id = str(uuid4())
    input_path = transcode_input_path("user-1", job_id, "mp4")
    input_path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            ffmpeg,
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=640x360:rate=30",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=1000:sample_rate=48000",
            "-t",
            "2",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-crf",
            "18",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(input_path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    async with sessions() as session:
        session.add(
            DownloadJob(
                id=job_id,
                user_id="user-1",
                source_url="",
                title="Test clip",
                creator="Uploaded video",
                duration_sec=2,
                destination=".",
                filename="Test clip",
                selection_json=json.dumps(
                    {
                        "mode": "video",
                        "videoQuality": "best",
                        "audioFormat": "best",
                        "container": "mp4",
                        "operation": "video-compression",
                        "inputExtension": "mp4",
                    }
                ),
                status="queued",
                extension="mp4",
                kind="video",
                quality_label="CRF 28",
            )
        )
        await session.commit()

    await DownloadWorker()._process_job(job_id)

    async with sessions() as session:
        job = await session.get(DownloadJob, job_id)
        assert job is not None
        assert job.status == "completed"
        assert job.progress == 1.0
        assert job.file_path is not None
        output_path = Path(job.file_path)

    output_probe = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_name,width,height",
            "-of",
            "json",
            str(output_path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    streams = json.loads(output_probe.stdout)["streams"]
    video_stream = next(stream for stream in streams if stream["codec_type"] == "video")
    audio_stream = next(stream for stream in streams if stream["codec_type"] == "audio")
    assert video_stream["codec_name"] == "h264"
    assert (video_stream["width"], video_stream["height"]) == (640, 360)
    assert audio_stream["codec_name"] == "aac"
    assert not input_path.exists()
    await engine.dispose()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("output_format", "output_extension", "audio_codec"),
    [
        ("mp3", "mp3", "mp3"),
        ("aac", "m4a", "aac"),
        ("wav", "wav", "pcm_s16le"),
        ("flac", "flac", "flac"),
        ("ogg", "ogg", "vorbis"),
    ],
)
async def test_worker_extracts_audio_without_video_and_records_the_result(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    output_format: str,
    output_extension: str,
    audio_codec: str,
) -> None:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if not ffmpeg or not ffprobe:
        pytest.skip("FFmpeg and FFprobe are required for this integration test.")

    engine, sessions = await _create_worker_database(tmp_path, monkeypatch)
    storage_path = tmp_path / "storage"
    monkeypatch.setattr("app.services.storage.settings.storage_path", str(storage_path))
    monkeypatch.setattr(
        "app.services.downloader.storage_disk_free_bytes",
        lambda: 10_000_000_000,
    )
    job_id = str(uuid4())
    input_path = transcode_input_path("user-1", job_id, "mp4")
    input_path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            ffmpeg,
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=320x240:rate=15",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=1000:sample_rate=48000",
            "-t",
            "2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            str(input_path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    async with sessions() as session:
        session.add(
            DownloadJob(
                id=job_id,
                user_id="user-1",
                source_url="",
                title="Test clip",
                creator="Uploaded video",
                duration_sec=0,
                destination=".",
                filename="Test clip",
                selection_json=json.dumps(
                    {
                        "mode": "audio",
                        "videoQuality": "best",
                        "audioFormat": "best",
                        "container": "mp4",
                        "operation": "audio-extraction",
                        "outputFormat": output_format,
                        "inputExtension": "mp4",
                    }
                ),
                status="queued",
                extension=output_extension,
                kind="audio",
                quality_label="MP3",
            )
        )
        await session.commit()

    await DownloadWorker()._process_job(job_id)

    async with sessions() as session:
        job = await session.get(DownloadJob, job_id)
        assert job is not None
        assert job.status == "completed"
        assert job.progress == 1.0
        assert job.file_path is not None
        output_path = Path(job.file_path)

    output_probe = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-show_entries",
            "stream=codec_type,codec_name",
            "-of",
            "json",
            str(output_path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    streams = json.loads(output_probe.stdout)["streams"]
    assert len(streams) == 1
    assert streams[0]["codec_type"] == "audio"
    assert streams[0]["codec_name"] == audio_codec
    assert output_path.suffix == f".{output_extension}"
    assert not input_path.exists()
    await engine.dispose()


@pytest.mark.asyncio
async def test_worker_creates_a_bounded_gif_from_an_uploaded_video(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ffmpeg = shutil.which("ffmpeg")
    ffprobe = shutil.which("ffprobe")
    if not ffmpeg or not ffprobe:
        pytest.skip("FFmpeg and FFprobe are required for this integration test.")

    engine, sessions = await _create_worker_database(tmp_path, monkeypatch)
    storage_path = tmp_path / "storage"
    monkeypatch.setattr("app.services.storage.settings.storage_path", str(storage_path))
    monkeypatch.setattr(
        "app.services.downloader.storage_disk_free_bytes",
        lambda: 10_000_000_000,
    )
    job_id = str(uuid4())
    input_path = transcode_input_path("user-1", job_id, "mp4")
    input_path.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            ffmpeg,
            "-y",
            "-v",
            "error",
            "-f",
            "lavfi",
            "-i",
            "testsrc=size=640x360:rate=30",
            "-t",
            "2",
            "-c:v",
            "libx264",
            "-pix_fmt",
            "yuv420p",
            str(input_path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    async with sessions() as session:
        session.add(
            DownloadJob(
                id=job_id,
                user_id="user-1",
                source_url="",
                title="Test clip",
                creator="Uploaded video",
                duration_sec=1,
                destination=".",
                filename="Test clip",
                selection_json=json.dumps(
                    {
                        "mode": "video",
                        "videoQuality": "GIF",
                        "audioFormat": "best",
                        "container": "gif",
                        "operation": "gif-conversion",
                        "sourceLibraryId": "lib_source",
                        "startTimeSec": 0.25,
                        "clipDurationSec": 1.0,
                        "inputExtension": "mp4",
                    }
                ),
                status="queued",
                extension="gif",
                kind="video",
                quality_label="GIF · 12 fps · 480 px",
            )
        )
        await session.commit()

    await DownloadWorker()._process_job(job_id)

    async with sessions() as session:
        job = await session.get(DownloadJob, job_id)
        assert job is not None
        assert job.status == "completed"
        assert job.progress == 1.0
        assert job.file_path is not None
        output_path = Path(job.file_path)

    output_probe = subprocess.run(
        [
            ffprobe,
            "-v",
            "error",
            "-count_frames",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=codec_name,width,height,avg_frame_rate,nb_read_frames",
            "-of",
            "json",
            str(output_path),
        ],
        check=True,
        capture_output=True,
        text=True,
    )
    stream = json.loads(output_probe.stdout)["streams"][0]
    assert stream["codec_name"] == "gif"
    assert (stream["width"], stream["height"]) == (480, 270)
    assert int(stream["nb_read_frames"]) == 12
    assert not input_path.exists()
    await engine.dispose()


@pytest.mark.asyncio
async def test_worker_requeues_interrupted_jobs_after_restart(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    engine, sessions = await _create_worker_database(tmp_path, monkeypatch)
    async with sessions() as session:
        session.add_all(
            [
                DownloadJob(
                    id=job_id,
                    user_id="user-1",
                    source_url=f"https://example.com/{job_id}",
                    title=job_id,
                    creator="Creator",
                    destination="~/Downloads/Astrid",
                    status=old_status,
                    progress=0.6,
                    downloaded_bytes=60,
                    total_bytes=100,
                    attempt_count=1,
                    extension="mp4",
                    kind="video",
                    quality_label="1080p",
                )
                for job_id, old_status in (
                    ("queued-job", "queued"),
                    ("downloading-job", "downloading"),
                    ("processing-job", "processing"),
                    ("paused-job", "paused"),
                )
            ]
        )
        await session.commit()

    worker = DownloadWorker()
    await worker._recover_jobs()

    recovered_ids = {
        worker._queue.get_nowait(),
        worker._queue.get_nowait(),
        worker._queue.get_nowait(),
    }
    async with sessions() as session:
        jobs = (await session.execute(select(DownloadJob))).scalars().all()
        statuses = {job.id: (job.status, job.progress, job.downloaded_bytes) for job in jobs}

    assert recovered_ids == {"queued-job", "downloading-job", "processing-job"}
    assert statuses["downloading-job"] == ("queued", 0.0, 0)
    assert statuses["processing-job"] == ("queued", 0.0, 0)
    assert statuses["paused-job"][0] == "paused"
    await engine.dispose()


@pytest.mark.asyncio
async def test_worker_coalesces_duplicate_queue_entries() -> None:
    worker = DownloadWorker()

    await worker.enqueue("job-1")
    await worker.enqueue("job-1")

    assert worker._queue.qsize() == 1


@pytest.mark.asyncio
async def test_progress_sync_retries_transient_database_errors(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    worker = DownloadWorker()
    attempts = 0

    async def flaky_sync(job_id: str, payload: dict) -> None:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            raise SQLAlchemyError("temporary database failure")

    monkeypatch.setattr(worker, "_sync_progress", flaky_sync)
    updates: asyncio.Queue[dict | None] = asyncio.Queue()
    await updates.put({"progress": 0.5})
    await updates.put(None)

    await worker._sync_progress_loop("job-1", updates)

    assert attempts == 2


@pytest.mark.asyncio
async def test_worker_retries_a_failed_attempt_and_persists_progress(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    engine, sessions = await _create_worker_database(tmp_path, monkeypatch)
    monkeypatch.setattr("app.services.storage.settings.storage_path", str(tmp_path / "storage"))
    monkeypatch.setattr("app.services.downloader.settings.download_max_retries", 1)
    monkeypatch.setattr("app.services.downloader.settings.download_retry_backoff_seconds", 0)
    async with sessions() as session:
        session.add(
            DownloadJob(
                id="job-retry",
                user_id="user-1",
                source_url="https://example.com/video",
                title="Video",
                creator="Creator",
                destination="~/Downloads/Astrid",
                status="queued",
                extension="mp4",
                kind="video",
                quality_label="1080p",
            )
        )
        await session.commit()

    worker = DownloadWorker()
    original_sync = worker._sync_progress
    persisted_progress: list[float] = []

    async def record_progress(job_id: str, payload: dict) -> None:
        if "progress" in payload:
            persisted_progress.append(payload["progress"])
        await original_sync(job_id, payload)

    monkeypatch.setattr(worker, "_sync_progress", record_progress)
    attempts = 0

    def fake_download(ydl_options: dict, source_url: str) -> None:
        nonlocal attempts
        attempts += 1
        hook = ydl_options["progress_hooks"][0]
        hook(
            {
                "status": "downloading",
                "downloaded_bytes": 5,
                "total_bytes": 10,
                "speed": 2,
                "eta": 1,
            }
        )
        if attempts == 1:
            raise yt_dlp.utils.DownloadError("temporary network failure")
        hook({"status": "finished"})
        Path(ydl_options["outtmpl"]).write_bytes(b"completed media")

    monkeypatch.setattr(worker, "_download_sync", fake_download)

    await worker._process_job("job-retry")
    async with sessions() as session:
        retried = await session.get(DownloadJob, "job-retry")
        assert retried is not None
        assert retried.status == "queued"
        assert retried.attempt_count == 1

    await worker._process_job("job-retry")
    async with sessions() as session:
        completed = await session.get(DownloadJob, "job-retry")
        assert completed is not None
        assert completed.status == "completed"
        assert completed.attempt_count == 2
        assert await session.get(LibraryItem, "lib_job-retry") is not None

    assert attempts == 2
    assert 0.5 in persisted_progress
    while not worker._queue.empty():
        worker._queue.get_nowait()
        worker._queue.task_done()
    await engine.dispose()


@pytest.mark.asyncio
async def test_graceful_worker_shutdown_requeues_and_cleans_active_job(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    engine, sessions = await _create_worker_database(tmp_path, monkeypatch)
    monkeypatch.setattr("app.services.storage.settings.storage_path", str(tmp_path / "storage"))
    async with sessions() as session:
        session.add(
            DownloadJob(
                id="job-shutdown",
                user_id="user-1",
                source_url="https://example.com/video",
                title="Video",
                creator="Creator",
                destination="~/Downloads/Astrid",
                status="queued",
                extension="mp4",
                kind="video",
                quality_label="1080p",
            )
        )
        await session.commit()

    worker = DownloadWorker()
    download_started = threading.Event()
    output_paths: list[Path] = []

    def fake_download(ydl_options: dict, source_url: str) -> None:
        output = Path(ydl_options["outtmpl"])
        output_paths.append(output)
        output.write_bytes(b"partial")
        hook = ydl_options["progress_hooks"][0]
        download_started.set()
        while True:
            try:
                hook({"status": "downloading", "downloaded_bytes": 6, "total_bytes": 10})
            except yt_dlp.utils.DownloadError:
                return
            time.sleep(0.01)

    monkeypatch.setattr(worker, "_download_sync", fake_download)
    await worker.start()
    assert await asyncio.to_thread(download_started.wait, 2)
    await asyncio.wait_for(worker.stop(), timeout=5)

    async with sessions() as session:
        job = await session.get(DownloadJob, "job-shutdown")
        assert job is not None
        assert job.status == "queued"
        assert job.attempt_count == 0
    assert output_paths
    assert not output_paths[0].exists()
    assert worker._task is None
    await engine.dispose()


@pytest.mark.asyncio
async def test_worker_cancellation_stops_download_and_removes_partial_output(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    engine, sessions = await _create_worker_database(tmp_path, monkeypatch)
    monkeypatch.setattr("app.services.storage.settings.storage_path", str(tmp_path / "storage"))
    async with sessions() as session:
        session.add(
            DownloadJob(
                id="job-cancel",
                user_id="user-1",
                source_url="https://example.com/video",
                title="Video",
                creator="Creator",
                destination="~/Downloads/Astrid",
                status="downloading",
                extension="mp4",
                kind="video",
                quality_label="1080p",
            )
        )
        await session.commit()

    worker = DownloadWorker()
    download_started = threading.Event()
    resume_download = threading.Event()
    output_paths: list[Path] = []

    def fake_download(ydl_options: dict, source_url: str) -> None:
        output = Path(ydl_options["outtmpl"])
        output_paths.append(output)
        output.write_bytes(b"partial")
        hook = ydl_options["progress_hooks"][0]
        hook({"status": "downloading", "downloaded_bytes": 6, "total_bytes": 10})
        download_started.set()
        if not resume_download.wait(timeout=5):
            raise TimeoutError("test did not release the downloader")
        hook({"status": "downloading", "downloaded_bytes": 7, "total_bytes": 10})

    monkeypatch.setattr(worker, "_download_sync", fake_download)
    process_task = asyncio.create_task(worker._process_job("job-cancel"))
    assert await asyncio.to_thread(download_started.wait, 2)

    async with sessions() as session:
        job = await session.get(DownloadJob, "job-cancel")
        assert job is not None
        job.status = "cancelled"
        await session.commit()
    worker.request_stop("job-cancel", "cancelled")
    resume_download.set()
    await process_task

    async with sessions() as session:
        job = await session.get(DownloadJob, "job-cancel")
        assert job is not None
        assert job.status == "cancelled"
    assert output_paths
    assert not output_paths[0].exists()
    await engine.dispose()
