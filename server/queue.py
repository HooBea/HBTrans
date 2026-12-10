"""GPU-safe async worker queue, SSE broadcaster, cancellation, and TTL cleanup."""

from __future__ import annotations

import asyncio
import copy
import shutil
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from pdf_translator.config import PipelineCancelledError, TranslatorConfig, normalize_base_url
from pdf_translator.pipeline import PipelineResult, run_translation_pipeline

from .models import (
    RUNNING_STATUSES,
    TERMINAL_STATUSES,
    ArtifactInfo,
    TaskRecord,
    TaskStats,
)
from .storage import ConfigStore, ServerSettings, TaskStore, now_iso

MAX_LOG_LINES = 500


def guess_content_type(path: Path) -> str:
    ext = path.suffix.lower()
    if ext == ".pdf":
        return "application/pdf"
    if ext in {".md", ".markdown"}:
        return "text/markdown; charset=utf-8"
    if ext == ".json":
        return "application/json"
    return "application/octet-stream"


def build_artifact_info(
    task_id: str,
    key: str,
    path: Path,
    *,
    display_filename: str | None = None,
) -> ArtifactInfo:
    size = path.stat().st_size if path.exists() else 0
    return ArtifactInfo(
        key=key,
        filename=display_filename or path.name,
        size=size,
        content_type=guess_content_type(path),
        url=f"/api/v1/tasks/{task_id}/artifacts/{key}",
    )


def redact_secrets(text: str, secrets: tuple[str, ...]) -> str:
    out = text
    for secret in secrets:
        s = (secret or "").strip()
        if len(s) >= 6 and s in out:
            out = out.replace(s, "[REDACTED]")
    return out


def _mock_translate(text: str) -> str:
    """Fast deterministic local mock translation preserving <m0/> placeholders."""
    return f"[模拟译文] {text}"


@dataclass
class JobSpec:
    task_id: str
    pdf_path: Path
    output_dir: Path
    modes: list[str]
    target_lang: str
    pages: str = "all"
    skip_references: bool | None = None
    fixed_translate_tables: bool | None = None
    mineru_ocr_mode: str | None = None
    mineru_tier: str | None = None
    auto_glossary: bool | None = None
    custom_glossary: dict[str, str] = field(default_factory=dict)
    model_override: str | None = None
    base_url_override: str | None = None
    # Ephemeral secret kept strictly in memory and never persisted to SQLite/logs
    api_key_override: str | None = None
    force_parse: bool = False
    use_cache: bool = True
    mock: bool = False


class TaskQueueManager:
    """Single/N-worker GPU-safe queue coordinating pipeline execution and SSE streaming."""

    def __init__(
        self,
        settings: ServerSettings,
        config_store: ConfigStore,
        task_store: TaskStore,
    ):
        self.settings = settings
        self.config_store = config_store
        self.task_store = task_store

        self._loop: asyncio.AbstractEventLoop | None = None
        self._queue: asyncio.Queue[JobSpec | None] | None = None
        self._workers: list[asyncio.Task[None]] = []
        self._cleanup_task: asyncio.Task[None] | None = None
        self._started = False

        self._state_lock = threading.RLock()
        self._cancel_events: dict[str, threading.Event] = {}
        self._deleted_tasks: set[str] = set()
        self._subscribers: dict[str, set[asyncio.Queue[TaskRecord | None]]] = {}

    async def start(self) -> None:
        if self._started:
            return
        self.task_store.init()
        self.task_store.mark_interrupted_tasks_failed()
        self._loop = asyncio.get_running_loop()
        self._queue = asyncio.Queue()
        self._started = True

        worker_count = max(1, int(self.settings.max_concurrent_jobs))
        for idx in range(worker_count):
            t = asyncio.create_task(self._worker_loop(idx), name=f"hbtrans-worker-{idx}")
            self._workers.append(t)

        if self.settings.job_ttl_hours > 0:
            self._cleanup_task = asyncio.create_task(
                self._ttl_cleanup_loop(), name="hbtrans-ttl-cleanup"
            )

    async def stop(self) -> None:
        if not self._started:
            return
        self._started = False

        # Signal any running tasks to stop cleanly
        with self._state_lock:
            for ev in self._cancel_events.values():
                ev.set()

        if self._cleanup_task is not None:
            self._cleanup_task.cancel()
            try:
                await self._cleanup_task
            except asyncio.CancelledError:
                pass
            self._cleanup_task = None

        if self._queue is not None:
            for _ in self._workers:
                await self._queue.put(None)

        if self._workers:
            await asyncio.gather(*self._workers, return_exceptions=True)
            self._workers.clear()

        # Close any remaining SSE subscribers
        for queues in list(self._subscribers.values()):
            for q in list(queues):
                try:
                    q.put_nowait(None)
                except asyncio.QueueFull:
                    pass
        self._subscribers.clear()

    def subscribe(self, task_id: str) -> asyncio.Queue[TaskRecord | None]:
        q: asyncio.Queue[TaskRecord | None] = asyncio.Queue(maxsize=256)
        self._subscribers.setdefault(task_id, set()).add(q)
        return q

    def unsubscribe(self, task_id: str, q: asyncio.Queue[TaskRecord | None]) -> None:
        subs = self._subscribers.get(task_id)
        if not subs:
            return
        subs.discard(q)
        if not subs:
            self._subscribers.pop(task_id, None)

    def _deliver_to_subscribers(self, task_id: str, item: TaskRecord | None) -> None:
        subs = self._subscribers.get(task_id)
        if not subs:
            return
        for q in list(subs):
            try:
                q.put_nowait(item)
            except asyncio.QueueFull:
                # Drop oldest event to keep latest state flowing
                try:
                    q.get_nowait()
                    q.put_nowait(item)
                except Exception:
                    pass

    def _broadcast(self, record: TaskRecord) -> None:
        snapshot = record.model_copy(deep=True)
        loop = self._loop
        if loop is not None and not loop.is_closed():
            try:
                running_loop = asyncio.get_running_loop()
            except RuntimeError:
                running_loop = None
            if running_loop is loop:
                self._deliver_to_subscribers(snapshot.task_id, snapshot)
            else:
                loop.call_soon_threadsafe(self._deliver_to_subscribers, snapshot.task_id, snapshot)

    def _close_subscribers(self, task_id: str) -> None:
        loop = self._loop
        if loop is not None and not loop.is_closed():
            try:
                running_loop = asyncio.get_running_loop()
            except RuntimeError:
                running_loop = None
            if running_loop is loop:
                self._deliver_to_subscribers(task_id, None)
            else:
                loop.call_soon_threadsafe(self._deliver_to_subscribers, task_id, None)

    async def enqueue(self, spec: JobSpec) -> None:
        if not self._started:
            await self.start()
        with self._state_lock:
            self._cancel_events[spec.task_id] = threading.Event()
        assert self._queue is not None
        await self._queue.put(spec)

    def cancel_task(self, task_id: str) -> TaskRecord | None:
        with self._state_lock:
            record = self.task_store.get_task(task_id)
            if record is None:
                return None
            if record.status in TERMINAL_STATUSES:
                return record

            ev = self._cancel_events.get(task_id)
            if ev is None:
                ev = threading.Event()
                self._cancel_events[task_id] = ev
            ev.set()

            now_ts = time.time()
            started_ts = self.task_store.get_started_ts(task_id)
            record.status = "cancelled"
            record.stage_message = "任务已取消"
            record.finished_at = now_iso()
            if started_ts is not None:
                record.elapsed_sec = round(max(0.0, now_ts - started_ts), 2)
            record.logs.append("[系统] 用户请求取消任务")
            if len(record.logs) > MAX_LOG_LINES:
                record.logs = record.logs[-MAX_LOG_LINES:]

            self.task_store.update_task(record, finished_ts=now_ts)
            self._broadcast(record)
            return record

    def delete_task(self, task_id: str) -> bool:
        with self._state_lock:
            existing = self.task_store.get_task(task_id)
            if existing is None:
                return False
            self._deleted_tasks.add(task_id)
            ev = self._cancel_events.get(task_id)
            if ev is not None:
                ev.set()
            deleted = self.task_store.delete_task(task_id)

        task_dir = self.task_store.task_dir(task_id)
        if task_dir.exists():
            shutil.rmtree(task_dir, ignore_errors=True)
        self._close_subscribers(task_id)
        return deleted

    def cleanup_expired_tasks(self, ttl_hours: float | None = None) -> int:
        eff_ttl = self.settings.job_ttl_hours if ttl_hours is None else ttl_hours
        if eff_ttl <= 0:
            return 0
        expired_ids = self.task_store.list_expired_terminal_task_ids(eff_ttl)
        removed = 0
        for tid in expired_ids:
            if self.delete_task(tid):
                removed += 1
        return removed

    async def _ttl_cleanup_loop(self) -> None:
        interval = min(300.0, max(15.0, self.settings.job_ttl_hours * 900.0))
        while True:
            try:
                await asyncio.sleep(interval)
                await asyncio.to_thread(self.cleanup_expired_tasks)
            except asyncio.CancelledError:
                break
            except Exception:
                pass

    async def _worker_loop(self, worker_idx: int) -> None:
        assert self._queue is not None
        while True:
            spec = await self._queue.get()
            try:
                if spec is None:
                    return
                with self._state_lock:
                    if spec.task_id in self._deleted_tasks:
                        continue
                    ev = self._cancel_events.get(spec.task_id)
                    if ev is not None and ev.is_set():
                        continue
                    rec = self.task_store.get_task(spec.task_id)
                    if rec is None or rec.status in TERMINAL_STATUSES:
                        continue
                await asyncio.to_thread(self._execute_job_sync, spec)
            finally:
                if spec is not None:
                    with self._state_lock:
                        self._cancel_events.pop(spec.task_id, None)
                self._queue.task_done()

    def _build_job_config(self, spec: JobSpec) -> tuple[TranslatorConfig, tuple[str, ...]]:
        cfg = copy.deepcopy(self.config_store.get_runtime_config())
        cfg.target_lang = spec.target_lang or cfg.target_lang
        if spec.skip_references is not None:
            cfg.skip_references = spec.skip_references
        if spec.fixed_translate_tables is not None:
            cfg.fixed_translate_tables = spec.fixed_translate_tables
        if spec.mineru_ocr_mode:
            cfg.mineru_ocr_mode = spec.mineru_ocr_mode
        if spec.mineru_tier:
            cfg.mineru_tier = spec.mineru_tier
        if spec.auto_glossary is not None:
            cfg.auto_glossary = spec.auto_glossary
        if spec.model_override:
            cfg.model = spec.model_override.strip()
        if spec.base_url_override:
            cfg.base_url = normalize_base_url(spec.base_url_override)

        secrets: list[str] = []
        if cfg.api_key:
            secrets.append(cfg.api_key)
        if spec.api_key_override:
            cfg.api_key = spec.api_key_override.strip()
            secrets.append(cfg.api_key)
        return cfg, tuple(secrets)

    def _mutate_active_task(
        self,
        task_id: str,
        mutator: Callable[[TaskRecord], None],
        *,
        artifact_paths: dict[str, str] | None = None,
        started_ts: float | None = None,
        finished_ts: float | None = None,
        allow_when_cancelled: bool = False,
    ) -> TaskRecord | None:
        with self._state_lock:
            if task_id in self._deleted_tasks:
                return None
            record = self.task_store.get_task(task_id)
            if record is None:
                return None
            ev = self._cancel_events.get(task_id)
            if not allow_when_cancelled and (
                record.status == "cancelled" or (ev is not None and ev.is_set())
            ):
                return None
            mutator(record)
            if len(record.logs) > MAX_LOG_LINES:
                record.logs = record.logs[-MAX_LOG_LINES:]
            ok = self.task_store.update_task(
                record,
                artifact_paths=artifact_paths,
                started_ts=started_ts,
                finished_ts=finished_ts,
            )
            if not ok:
                return None
            self._broadcast(record)
            return record

    def _execute_job_sync(self, spec: JobSpec) -> None:
        task_id = spec.task_id
        with self._state_lock:
            cancel_event = self._cancel_events.setdefault(task_id, threading.Event())

        def is_cancelled() -> bool:
            with self._state_lock:
                return cancel_event.is_set() or task_id in self._deleted_tasks

        cfg, secrets = self._build_job_config(spec)
        start_ts = time.time()
        start_iso = now_iso()

        def _mark_started(rec: TaskRecord) -> None:
            rec.status = "parsing"
            rec.progress = 10
            rec.stage_message = f"正在使用 MinerU ({cfg.mineru_tier}) 解析 PDF..."
            rec.started_at = start_iso
            rec.elapsed_sec = 0.0

        if self._mutate_active_task(task_id, _mark_started, started_ts=start_ts) is None:
            return

        def _on_log(msg: str) -> None:
            safe_msg = redact_secrets(str(msg), secrets)

            def _append(rec: TaskRecord) -> None:
                rec.logs.append(safe_msg)
                rec.elapsed_sec = round(max(0.0, time.time() - start_ts), 2)

            self._mutate_active_task(task_id, _append)

        def _on_stage(stage_status: str, progress: int, message: str) -> None:
            safe_msg = redact_secrets(str(message), secrets)
            # Final "completed" transition is emitted after artifacts & stats are stored
            if stage_status == "completed":
                stage_status = "rendering"
                progress = 99

            def _apply_stage(rec: TaskRecord) -> None:
                if stage_status in RUNNING_STATUSES:
                    rec.status = stage_status  # type: ignore[assignment]
                rec.progress = max(0, min(99, int(progress)))
                rec.stage_message = safe_msg
                rec.elapsed_sec = round(max(0.0, time.time() - start_ts), 2)

            self._mutate_active_task(task_id, _apply_stage)

        try:
            result: PipelineResult = run_translation_pipeline(
                spec.pdf_path,
                spec.output_dir,
                cfg,
                modes=set(spec.modes),
                pages=spec.pages,
                custom_glossary=spec.custom_glossary or None,
                force_parse=spec.force_parse,
                use_cache=spec.use_cache,
                mock_fn=_mock_translate if spec.mock else None,
                progress_cb=_on_log,
                stage_cb=_on_stage,
                cancel_check=is_cancelled,
            )

            if is_cancelled():
                raise PipelineCancelledError("任务已取消")

            end_ts = time.time()
            end_iso = now_iso()
            artifact_paths = self.task_store.get_artifact_paths(task_id)
            new_artifacts: dict[str, ArtifactInfo] = {}
            for key, path in result.outputs.items():
                if path and Path(path).exists():
                    resolved = Path(path).resolve()
                    artifact_paths[key] = str(resolved)
                    new_artifacts[key] = build_artifact_info(task_id, key, resolved)

            stats_model = TaskStats(
                total_items=result.stats.total_items,
                cache_hits=result.stats.cache_hits,
                api_translated=result.stats.api_translated,
                fallbacks=result.stats.fallbacks,
                glossary_terms=result.stats.glossary_terms,
            )

            def _mark_completed(rec: TaskRecord) -> None:
                rec.status = "completed"
                rec.progress = 100
                rec.stage_message = f"全部完成（耗时 {round(max(0.0, end_ts - start_ts), 1)}s）"
                rec.finished_at = end_iso
                rec.elapsed_sec = round(max(0.0, end_ts - start_ts), 2)
                rec.error = None
                rec.stats = stats_model
                rec.glossary = dict(result.glossary or {})
                rec.artifacts.update(new_artifacts)

            self._mutate_active_task(
                task_id,
                _mark_completed,
                artifact_paths=artifact_paths,
                finished_ts=end_ts,
            )

        except PipelineCancelledError:
            end_ts = time.time()
            end_iso = now_iso()

            def _ensure_cancelled(rec: TaskRecord) -> None:
                rec.status = "cancelled"
                rec.stage_message = "任务已取消"
                if not rec.finished_at:
                    rec.finished_at = end_iso
                rec.elapsed_sec = round(max(0.0, end_ts - start_ts), 2)

            self._mutate_active_task(
                task_id,
                _ensure_cancelled,
                finished_ts=end_ts,
                allow_when_cancelled=True,
            )

        except Exception as exc:
            if is_cancelled():
                return
            end_ts = time.time()
            end_iso = now_iso()
            safe_err = redact_secrets(f"{type(exc).__name__}: {exc}", secrets)

            def _mark_failed(rec: TaskRecord) -> None:
                rec.status = "failed"
                rec.error = safe_err
                rec.stage_message = f"处理失败: {safe_err[:120]}"
                rec.finished_at = end_iso
                rec.elapsed_sec = round(max(0.0, end_ts - start_ts), 2)
                rec.logs.append(f"[错误] {safe_err}")

            self._mutate_active_task(
                task_id,
                _mark_failed,
                finished_ts=end_ts,
            )
