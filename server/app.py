"""HBTrans FastAPI application implementing all endpoints in API_CONTRACT.md."""

from __future__ import annotations

import asyncio
import json
import re
import shutil
import uuid
from contextlib import asynccontextmanager
from datetime import datetime
from functools import lru_cache
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, UploadFile, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, StreamingResponse

from . import SERVICE_NAME, SERVICE_VERSION
from .auth import make_auth_dependency
from .models import (
    DEFAULT_TASK_MODES,
    TERMINAL_STATUSES,
    VALID_MODES,
    VALID_MODES_SET,
    VALID_OCR_MODES,
    VALID_TIERS,
    DeleteTaskResponse,
    GlossaryPayload,
    HealthResponse,
    ServerConfigResponse,
    ServerConfigUpdate,
    TaskListResponse,
    TaskRecord,
)
from .queue import JobSpec, TaskQueueManager, build_artifact_info
from .storage import ConfigStore, GlossaryStore, ServerSettings, TaskStore, now_iso

UPLOAD_CHUNK_SIZE = 1024 * 1024  # 1 MiB
UNSAFE_FILENAME_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]+')


@lru_cache(maxsize=1)
def detect_gpu() -> tuple[bool, str | None]:
    """Safely probe CUDA availability without crashing on CPU-only machines."""
    try:
        import torch

        if torch.cuda.is_available():
            return True, str(torch.cuda.get_device_name(0))
    except Exception:
        pass
    return False, None


def _generate_task_id() -> str:
    stamp = datetime.now().astimezone().strftime("%Y%m%d_%H%M%S")
    return f"{stamp}_{uuid.uuid4().hex[:6]}"


def _sanitize_pdf_filename(raw_name: str | None) -> tuple[str, str]:
    """Return (display_filename, safe_disk_filename) preventing traversal and path length issues."""
    base = Path(raw_name or "document.pdf").name.strip() or "document.pdf"
    display = UNSAFE_FILENAME_RE.sub("_", base).strip(". ") or "document.pdf"
    if not display.lower().endswith(".pdf"):
        display = f"{display}.pdf"

    stem = Path(display).stem[:110].strip(". ") or "document"
    disk_name = f"{stem}.pdf"
    return display, disk_name


def _parse_bool_form(raw: str | None, *, default: bool | None = None, field_name: str = "") -> bool | None:
    if raw is None or not str(raw).strip():
        return default
    val = str(raw).strip().lower()
    if val in {"1", "true", "yes", "on"}:
        return True
    if val in {"0", "false", "no", "off"}:
        return False
    raise HTTPException(
        status_code=status.HTTP_400_BAD_REQUEST,
        detail=f"Invalid boolean value for '{field_name}': {raw!r}",
    )


def _parse_modes(raw: str | None) -> list[str]:
    if raw is None or not raw.strip():
        return list(DEFAULT_TASK_MODES)
    s = raw.strip()
    items: list[str]
    if s.startswith("["):
        try:
            parsed = json.loads(s)
        except json.JSONDecodeError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid JSON in 'modes': {exc}",
            ) from exc
        if not isinstance(parsed, list) or not all(isinstance(x, str) for x in parsed):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="'modes' JSON must be an array of mode strings",
            )
        items = [x.strip() for x in parsed if x.strip()]
    else:
        items = [x.strip() for x in s.split(",") if x.strip()]

    if not items:
        return list(DEFAULT_TASK_MODES)

    expanded: list[str] = []
    for m in items:
        if m == "all":
            for vm in VALID_MODES:
                if vm not in expanded:
                    expanded.append(vm)
        elif m in VALID_MODES_SET:
            if m not in expanded:
                expanded.append(m)
        else:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Invalid mode {m!r}. Valid modes: {list(VALID_MODES)}",
            )
    return expanded


def _parse_json_dict(raw: str | None, field_name: str) -> dict[str, Any]:
    if raw is None or not raw.strip():
        return {}
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Invalid JSON in '{field_name}': {exc}",
        ) from exc
    if not isinstance(parsed, dict):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"'{field_name}' must be a JSON object",
        )
    return parsed


def _check_pdf_header(path: Path) -> bool:
    try:
        with path.open("rb") as fh:
            head = fh.read(1024)
        return b"%PDF-" in head
    except Exception:
        return False


def _content_disposition(filename: str, *, attachment: bool) -> str:
    disp = "attachment" if attachment else "inline"
    ascii_fallback = "".join(ch if 32 <= ord(ch) < 127 and ch not in {'"', "\\"} else "_" for ch in filename)
    ascii_fallback = ascii_fallback.strip() or "download"
    encoded = quote(filename, safe="")
    return f'{disp}; filename="{ascii_fallback}"; filename*=UTF-8\'\'{encoded}'


def create_app(settings: ServerSettings | None = None) -> FastAPI:
    cfg_settings = settings or ServerSettings.from_env()
    config_store = ConfigStore(
        cfg_settings.data_dir,
        env_path=cfg_settings.env_path,
        cache_path=cfg_settings.effective_cache_path,
    )
    glossary_store = GlossaryStore(cfg_settings.data_dir)
    task_store = TaskStore(cfg_settings.data_dir)
    queue_manager = TaskQueueManager(cfg_settings, config_store, task_store)
    require_auth = make_auth_dependency(cfg_settings.api_token)

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        await queue_manager.start()
        try:
            yield
        finally:
            await queue_manager.stop()

    app = FastAPI(
        title=f"{SERVICE_NAME} API",
        version=SERVICE_VERSION,
        description="HBTrans portable PDF translation & typesetting service",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg_settings.cors_origins,
        allow_credentials=False,
        allow_methods=["*"],
        allow_headers=["*"],
        expose_headers=["Content-Disposition"],
    )

    # Expose internal handles on app.state for programmatic inspection & tests
    app.state.settings = cfg_settings
    app.state.config_store = config_store
    app.state.glossary_store = glossary_store
    app.state.task_store = task_store
    app.state.queue_manager = queue_manager

    @app.get("/api/v1/health", response_model=HealthResponse, tags=["System"])
    async def health() -> HealthResponse:
        gpu_ok, gpu_name = detect_gpu()
        runtime_cfg = config_store.get_runtime_config()
        pending, running = task_store.queue_counts()
        return HealthResponse(
            status="ok",
            service=SERVICE_NAME,
            version=SERVICE_VERSION,
            auth_required=bool(cfg_settings.api_token),
            gpu_available=gpu_ok,
            gpu_name=gpu_name,
            default_model=runtime_cfg.model,
            default_target_lang=runtime_cfg.target_lang,
            queue_pending=pending,
            queue_running=running,
            allow_local_path=cfg_settings.allow_local_path,
        )

    @app.get(
        "/api/v1/config",
        response_model=ServerConfigResponse,
        dependencies=[Depends(require_auth)],
        tags=["Config"],
    )
    async def get_config() -> ServerConfigResponse:
        return config_store.get_public_config(allow_local_path=cfg_settings.allow_local_path)

    @app.put(
        "/api/v1/config",
        response_model=ServerConfigResponse,
        dependencies=[Depends(require_auth)],
        tags=["Config"],
    )
    async def put_config(payload: ServerConfigUpdate) -> ServerConfigResponse:
        try:
            return config_store.update(payload, allow_local_path=cfg_settings.allow_local_path)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc

    @app.get(
        "/api/v1/glossary",
        response_model=GlossaryPayload,
        dependencies=[Depends(require_auth)],
        tags=["Glossary"],
    )
    async def get_glossary() -> GlossaryPayload:
        return GlossaryPayload(glossary=glossary_store.get())

    @app.put(
        "/api/v1/glossary",
        response_model=GlossaryPayload,
        dependencies=[Depends(require_auth)],
        tags=["Glossary"],
    )
    async def put_glossary(payload: GlossaryPayload) -> GlossaryPayload:
        updated = glossary_store.set(payload.glossary)
        return GlossaryPayload(glossary=updated)

    @app.post(
        "/api/v1/tasks",
        response_model=TaskRecord,
        status_code=status.HTTP_202_ACCEPTED,
        dependencies=[Depends(require_auth)],
        tags=["Tasks"],
    )
    async def create_task(
        file: UploadFile | None = File(default=None),
        local_path: str | None = Form(default=None),
        modes: str | None = Form(default=None),
        target_lang: str | None = Form(default=None),
        pages: str | None = Form(default="all"),
        skip_references: str | None = Form(default=None),
        fixed_translate_tables: str | None = Form(default=None),
        mineru_ocr_mode: str | None = Form(default=None),
        mineru_tier: str | None = Form(default=None),
        auto_glossary: str | None = Form(default=None),
        glossary_json: str | None = Form(default=None),
        model: str | None = Form(default=None),
        base_url: str | None = Form(default=None),
        api_key: str | None = Form(default=None),
        force_parse: str | None = Form(default=None),
        use_cache: str | None = Form(default=None),
        mock: str | None = Form(default=None),
        source_client: str | None = Form(default="web"),
        source_meta: str | None = Form(default=None),
    ) -> TaskRecord:
        has_upload = file is not None and bool((file.filename or "").strip())
        has_local = bool((local_path or "").strip())

        if not has_upload and not has_local:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Either 'file' upload or 'local_path' is required",
            )
        if not has_upload and has_local and not cfg_settings.allow_local_path:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="local_path is disabled on this server",
            )

        selected_modes = _parse_modes(modes)
        runtime_cfg = config_store.get_runtime_config()

        eff_target_lang = (target_lang or "").strip() or runtime_cfg.target_lang
        eff_pages = (pages or "").strip() or "all"
        eff_skip_refs = _parse_bool_form(skip_references, default=None, field_name="skip_references")
        eff_fixed_tables = _parse_bool_form(
            fixed_translate_tables, default=None, field_name="fixed_translate_tables"
        )
        eff_auto_glossary = _parse_bool_form(auto_glossary, default=None, field_name="auto_glossary")
        eff_force_parse = bool(_parse_bool_form(force_parse, default=False, field_name="force_parse"))
        eff_use_cache = bool(_parse_bool_form(use_cache, default=True, field_name="use_cache"))
        eff_mock = bool(_parse_bool_form(mock, default=False, field_name="mock"))

        eff_ocr_mode: str | None = None
        if mineru_ocr_mode and mineru_ocr_mode.strip():
            cand = mineru_ocr_mode.strip().lower()
            if cand not in VALID_OCR_MODES:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Invalid mineru_ocr_mode: {mineru_ocr_mode!r}",
                )
            eff_ocr_mode = cand

        eff_tier: str | None = None
        if mineru_tier and mineru_tier.strip():
            cand_tier = mineru_tier.strip().lower()
            if cand_tier not in VALID_TIERS:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Invalid mineru_tier: {mineru_tier!r}",
                )
            eff_tier = cand_tier

        per_task_glossary = GlossaryStore.clean_glossary(_parse_json_dict(glossary_json, "glossary_json"))
        merged_glossary = glossary_store.get()
        merged_glossary.update(per_task_glossary)

        parsed_meta = _parse_json_dict(source_meta, "source_meta")
        eff_client = (source_client or "").strip() or "web"

        task_id = _generate_task_id()
        task_store.init()
        task_dir = task_store.task_dir(task_id)
        source_dir = task_dir / "source"
        output_dir = task_dir / "output"
        source_dir.mkdir(parents=True, exist_ok=True)
        output_dir.mkdir(parents=True, exist_ok=True)

        try:
            if has_upload:
                assert file is not None
                display_name, disk_name = _sanitize_pdf_filename(file.filename)
                dest_pdf = source_dir / disk_name
                total_bytes = 0
                with dest_pdf.open("wb") as out_fh:
                    while True:
                        chunk = await file.read(UPLOAD_CHUNK_SIZE)
                        if not chunk:
                            break
                        total_bytes += len(chunk)
                        if total_bytes > cfg_settings.max_upload_bytes:
                            raise HTTPException(
                                status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                                detail=f"Uploaded file exceeds maximum size of {cfg_settings.max_upload_mb} MB",
                            )
                        out_fh.write(chunk)
                await file.close()
                if total_bytes == 0:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="Uploaded PDF file is empty",
                    )
            else:
                src_local = Path(str(local_path).strip()).expanduser().resolve()
                if not src_local.exists() or not src_local.is_file():
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=f"local_path does not exist or is not a file: {src_local}",
                    )
                local_size = src_local.stat().st_size
                if local_size == 0:
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail="local_path PDF file is empty",
                    )
                if local_size > cfg_settings.max_upload_bytes:
                    raise HTTPException(
                        status_code=status.HTTP_413_CONTENT_TOO_LARGE,
                        detail=f"File exceeds maximum size of {cfg_settings.max_upload_mb} MB",
                    )
                display_name, disk_name = _sanitize_pdf_filename(src_local.name)
                dest_pdf = source_dir / disk_name
                shutil.copy2(src_local, dest_pdf)

            if not _check_pdf_header(dest_pdf):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Input file does not appear to be a valid PDF",
                )
        except Exception:
            shutil.rmtree(task_dir, ignore_errors=True)
            raise

        source_artifact = build_artifact_info(
            task_id,
            "source_pdf",
            dest_pdf,
            display_filename=display_name,
        )
        record = TaskRecord(
            task_id=task_id,
            filename=display_name,
            status="queued",
            progress=0,
            stage_message="任务已入队，等待处理...",
            modes=selected_modes,
            target_lang=eff_target_lang,
            created_at=now_iso(),
            started_at=None,
            finished_at=None,
            elapsed_sec=0.0,
            error=None,
            source_client=eff_client,
            source_meta=parsed_meta,
            stats=None,
            glossary=dict(merged_glossary),
            artifacts={"source_pdf": source_artifact},
            logs=[],
        )
        task_store.create_task(record, {"source_pdf": str(dest_pdf.resolve())})

        spec = JobSpec(
            task_id=task_id,
            pdf_path=dest_pdf.resolve(),
            output_dir=output_dir.resolve(),
            modes=selected_modes,
            target_lang=eff_target_lang,
            pages=eff_pages,
            skip_references=eff_skip_refs,
            fixed_translate_tables=eff_fixed_tables,
            mineru_ocr_mode=eff_ocr_mode,
            mineru_tier=eff_tier,
            auto_glossary=eff_auto_glossary,
            custom_glossary=merged_glossary,
            model_override=(model or "").strip() or None,
            base_url_override=(base_url or "").strip() or None,
            api_key_override=(api_key or "").strip() or None,
            force_parse=eff_force_parse,
            use_cache=eff_use_cache,
            mock=eff_mock,
        )
        await queue_manager.enqueue(spec)
        return record

    @app.get(
        "/api/v1/tasks",
        response_model=TaskListResponse,
        dependencies=[Depends(require_auth)],
        tags=["Tasks"],
    )
    async def list_tasks(
        limit: int = Query(default=50, ge=1, le=500),
        offset: int = Query(default=0, ge=0),
    ) -> TaskListResponse:
        tasks, total = task_store.list_tasks(limit=limit, offset=offset)
        return TaskListResponse(tasks=tasks, total=total)

    @app.get(
        "/api/v1/tasks/{task_id}",
        response_model=TaskRecord,
        dependencies=[Depends(require_auth)],
        tags=["Tasks"],
    )
    async def get_task(task_id: str) -> TaskRecord:
        record = task_store.get_task(task_id)
        if record is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
        return record

    @app.get(
        "/api/v1/tasks/{task_id}/events",
        dependencies=[Depends(require_auth)],
        tags=["Tasks"],
    )
    async def stream_task_events(task_id: str, request: Request) -> StreamingResponse:
        existing = task_store.get_task(task_id)
        if existing is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")

        sub_q = queue_manager.subscribe(task_id)

        async def _event_generator():
            try:
                initial = task_store.get_task(task_id)
                if initial is None:
                    return
                yield f"event: update\ndata: {initial.model_dump_json()}\n\n"
                if initial.status in TERMINAL_STATUSES:
                    return

                ping_interval = max(1.0, float(cfg_settings.sse_ping_seconds))
                while True:
                    if await request.is_disconnected():
                        break
                    try:
                        item = await asyncio.wait_for(sub_q.get(), timeout=ping_interval)
                    except asyncio.TimeoutError:
                        if await request.is_disconnected():
                            break
                        latest = task_store.get_task(task_id)
                        if latest is None:
                            break
                        if latest.status in TERMINAL_STATUSES:
                            yield f"event: update\ndata: {latest.model_dump_json()}\n\n"
                            break
                        yield ": ping\n\n"
                        continue

                    if item is None:
                        break
                    yield f"event: update\ndata: {item.model_dump_json()}\n\n"
                    if item.status in TERMINAL_STATUSES:
                        break
            except asyncio.CancelledError:
                return
            finally:
                queue_manager.unsubscribe(task_id, sub_q)

        return StreamingResponse(
            _event_generator(),
            media_type="text/event-stream",
            headers={
                "Cache-Control": "no-cache",
                "Connection": "keep-alive",
                "X-Accel-Buffering": "no",
            },
        )

    @app.get(
        "/api/v1/tasks/{task_id}/artifacts/{artifact_key}",
        dependencies=[Depends(require_auth)],
        tags=["Tasks"],
    )
    async def get_task_artifact(
        task_id: str,
        artifact_key: str,
        download: str | None = Query(default=None),
    ) -> FileResponse:
        record = task_store.get_task(task_id)
        if record is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
        info = record.artifacts.get(artifact_key)
        file_path = task_store.get_artifact_path(task_id, artifact_key)
        if info is None or file_path is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Artifact not found")

        resolved = file_path.resolve()
        task_root = task_store.task_dir(task_id).resolve()
        try:
            resolved.relative_to(task_root)
        except ValueError as exc:
            raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Invalid artifact path") from exc

        if not resolved.exists() or not resolved.is_file():
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Artifact file missing on disk")

        as_attachment = bool(_parse_bool_form(download, default=False, field_name="download"))
        headers = {
            "Content-Disposition": _content_disposition(info.filename, attachment=as_attachment),
        }
        return FileResponse(
            path=str(resolved),
            media_type=info.content_type,
            headers=headers,
        )

    @app.post(
        "/api/v1/tasks/{task_id}/cancel",
        response_model=TaskRecord,
        dependencies=[Depends(require_auth)],
        tags=["Tasks"],
    )
    async def cancel_task(task_id: str) -> TaskRecord:
        record = queue_manager.cancel_task(task_id)
        if record is None:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
        return record

    @app.delete(
        "/api/v1/tasks/{task_id}",
        response_model=DeleteTaskResponse,
        dependencies=[Depends(require_auth)],
        tags=["Tasks"],
    )
    async def delete_task(task_id: str) -> DeleteTaskResponse:
        deleted = queue_manager.delete_task(task_id)
        if not deleted:
            raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Task not found")
        return DeleteTaskResponse(deleted=True, task_id=task_id)

    return app


app = create_app()
