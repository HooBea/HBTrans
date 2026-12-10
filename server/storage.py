"""Persistence layer: server settings, config/glossary stores, and SQLite task history."""

from __future__ import annotations

import json
import os
import sqlite3
import threading
import time
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any, Iterator

from dotenv import load_dotenv

from pdf_translator.config import (
    DEFAULT_CACHE_PATH,
    DEFAULT_ENV_PATH,
    PROJECT_ROOT,
    TranslatorConfig,
    normalize_base_url,
)

from .models import (
    ACTIVE_STATUSES,
    RUNNING_STATUSES,
    TERMINAL_STATUSES,
    VALID_OCR_MODES,
    VALID_TIERS,
    ServerConfigResponse,
    ServerConfigUpdate,
    TaskRecord,
)


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def parse_bool_env(name: str, default: bool) -> bool:
    raw = os.getenv(name)
    if raw is None or not raw.strip():
        return default
    return raw.strip().lower() in {"1", "true", "yes", "on"}


def mask_api_key(key: str | None) -> str:
    raw = (key or "").strip()
    if not raw:
        return ""
    if len(raw) >= 10:
        return f"{raw[:4]}***{raw[-3:]}"
    if len(raw) >= 4:
        return f"{raw[:2]}***{raw[-1:]}"
    return "***"


def _atomic_write_json(path: Path, payload: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = path.with_suffix(path.suffix + f".tmp.{os.getpid()}.{threading.get_ident()}")
    tmp_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp_path, path)


@dataclass
class ServerSettings:
    host: str = "127.0.0.1"
    port: int = 18765
    api_token: str = ""
    cors_origins: list[str] = field(default_factory=lambda: ["*"])
    data_dir: Path = field(default_factory=lambda: PROJECT_ROOT / "data")
    allow_local_path: bool = True
    max_upload_mb: int = 100
    max_concurrent_jobs: int = 1
    job_ttl_hours: float = 0.0
    cache_path: Path | None = None
    env_path: Path = DEFAULT_ENV_PATH
    sse_ping_seconds: float = 15.0

    @property
    def max_upload_bytes(self) -> int:
        return max(1, int(self.max_upload_mb)) * 1024 * 1024

    @property
    def effective_cache_path(self) -> Path:
        if self.cache_path is not None:
            return Path(self.cache_path)
        env_cache = os.getenv("HBTRANS_CACHE_PATH", "").strip()
        if env_cache:
            return Path(env_cache).expanduser()
        # Use existing project-level translation cache locally when using default data dir
        if Path(self.data_dir).resolve() == (PROJECT_ROOT / "data").resolve():
            return DEFAULT_CACHE_PATH
        return Path(self.data_dir) / "translation_cache.sqlite3"

    @classmethod
    def from_env(cls, env_path: Path | None = None) -> "ServerSettings":
        target_env = env_path or DEFAULT_ENV_PATH
        load_dotenv(target_env, override=False)

        raw_origins = os.getenv("HBTRANS_CORS_ORIGINS", "*").strip()
        origins = [o.strip() for o in raw_origins.split(",") if o.strip()] or ["*"]

        raw_data_dir = os.getenv("HBTRANS_DATA_DIR", "").strip()
        data_dir = Path(raw_data_dir).expanduser() if raw_data_dir else (PROJECT_ROOT / "data")

        raw_cache = os.getenv("HBTRANS_CACHE_PATH", "").strip()
        cache_path = Path(raw_cache).expanduser() if raw_cache else None

        return cls(
            host=os.getenv("HBTRANS_HOST", "127.0.0.1").strip() or "127.0.0.1",
            port=max(1, int(os.getenv("HBTRANS_PORT", "18765"))),
            api_token=os.getenv("HBTRANS_API_TOKEN", "").strip(),
            cors_origins=origins,
            data_dir=data_dir,
            allow_local_path=parse_bool_env("HBTRANS_ALLOW_LOCAL_PATH", True),
            max_upload_mb=max(1, int(os.getenv("HBTRANS_MAX_UPLOAD_MB", "100"))),
            max_concurrent_jobs=max(1, int(os.getenv("HBTRANS_MAX_CONCURRENT_JOBS", "1"))),
            job_ttl_hours=max(0.0, float(os.getenv("HBTRANS_JOB_TTL_HOURS", "0"))),
            cache_path=cache_path,
            env_path=target_env,
        )


class ConfigStore:
    """Manages merged .env defaults + HBTRANS_DATA_DIR/server_config.json."""

    def __init__(self, data_dir: Path, *, env_path: Path = DEFAULT_ENV_PATH, cache_path: Path | None = None):
        self.data_dir = Path(data_dir)
        self.config_path = self.data_dir / "server_config.json"
        self.env_path = env_path
        self.cache_path = cache_path
        self._lock = threading.RLock()

    def _load_persisted(self) -> dict[str, Any]:
        if not self.config_path.exists():
            return {}
        try:
            data = json.loads(self.config_path.read_text(encoding="utf-8"))
            return data if isinstance(data, dict) else {}
        except Exception:
            return {}

    def get_runtime_config(self) -> TranslatorConfig:
        with self._lock:
            cfg = TranslatorConfig.from_env(self.env_path)
            # Server default matches API_CONTRACT.md (skip_references defaults to True unless overridden)
            cfg.skip_references = parse_bool_env("HBTRANS_SKIP_REFERENCES", True)
            if self.cache_path is not None:
                cfg.cache_path = Path(self.cache_path)

            saved = self._load_persisted()
            if saved.get("base_url"):
                cfg.base_url = normalize_base_url(str(saved["base_url"]))
            if saved.get("model"):
                cfg.model = str(saved["model"]).strip() or cfg.model
            if saved.get("api_key"):
                cfg.api_key = str(saved["api_key"]).strip()
            if saved.get("target_lang"):
                cfg.target_lang = str(saved["target_lang"]).strip() or cfg.target_lang
            if "concurrency" in saved and saved["concurrency"] is not None:
                cfg.concurrency = max(1, min(64, int(saved["concurrency"])))
            if "temperature" in saved and saved["temperature"] is not None:
                cfg.temperature = float(saved["temperature"])
            if "timeout" in saved and saved["timeout"] is not None:
                cfg.timeout = float(saved["timeout"])
            if "auto_glossary" in saved and saved["auto_glossary"] is not None:
                cfg.auto_glossary = bool(saved["auto_glossary"])
            if "skip_references" in saved and saved["skip_references"] is not None:
                cfg.skip_references = bool(saved["skip_references"])
            if "fixed_translate_tables" in saved and saved["fixed_translate_tables"] is not None:
                cfg.fixed_translate_tables = bool(saved["fixed_translate_tables"])
            if saved.get("mineru_tier") in VALID_TIERS:
                cfg.mineru_tier = str(saved["mineru_tier"])
            if saved.get("mineru_ocr_mode") in VALID_OCR_MODES:
                cfg.mineru_ocr_mode = str(saved["mineru_ocr_mode"])
            return cfg

    def get_public_config(self, *, allow_local_path: bool) -> ServerConfigResponse:
        cfg = self.get_runtime_config()
        key = (cfg.api_key or "").strip()
        return ServerConfigResponse(
            base_url=cfg.base_url,
            model=cfg.model,
            target_lang=cfg.target_lang,
            concurrency=cfg.concurrency,
            temperature=cfg.temperature,
            timeout=cfg.timeout,
            auto_glossary=cfg.auto_glossary,
            skip_references=cfg.skip_references,
            fixed_translate_tables=cfg.fixed_translate_tables,
            mineru_tier=cfg.mineru_tier,
            mineru_ocr_mode=cfg.mineru_ocr_mode,
            api_key_configured=bool(key),
            api_key_preview=mask_api_key(key),
            allow_local_path=allow_local_path,
        )

    def update(self, patch: ServerConfigUpdate, *, allow_local_path: bool) -> ServerConfigResponse:
        with self._lock:
            saved = self._load_persisted()

            if patch.base_url is not None and patch.base_url.strip():
                saved["base_url"] = normalize_base_url(patch.base_url)
            if patch.model is not None and patch.model.strip():
                saved["model"] = patch.model.strip()
            # Only update api_key when a non-empty value is supplied so blank form inputs never erase keys
            if patch.api_key is not None and patch.api_key.strip():
                saved["api_key"] = patch.api_key.strip()
            if patch.target_lang is not None and patch.target_lang.strip():
                saved["target_lang"] = patch.target_lang.strip()
            if patch.concurrency is not None:
                saved["concurrency"] = int(patch.concurrency)
            if patch.temperature is not None:
                saved["temperature"] = float(patch.temperature)
            if patch.timeout is not None:
                saved["timeout"] = float(patch.timeout)
            if patch.auto_glossary is not None:
                saved["auto_glossary"] = bool(patch.auto_glossary)
            if patch.skip_references is not None:
                saved["skip_references"] = bool(patch.skip_references)
            if patch.fixed_translate_tables is not None:
                saved["fixed_translate_tables"] = bool(patch.fixed_translate_tables)
            if patch.mineru_tier is not None:
                tier = patch.mineru_tier.strip().lower()
                if tier not in VALID_TIERS:
                    raise ValueError(f"Invalid mineru_tier: {patch.mineru_tier!r}. Must be one of {sorted(VALID_TIERS)}")
                saved["mineru_tier"] = tier
            if patch.mineru_ocr_mode is not None:
                ocr_mode = patch.mineru_ocr_mode.strip().lower()
                if ocr_mode not in VALID_OCR_MODES:
                    raise ValueError(
                        f"Invalid mineru_ocr_mode: {patch.mineru_ocr_mode!r}. Must be one of {sorted(VALID_OCR_MODES)}"
                    )
                saved["mineru_ocr_mode"] = ocr_mode

            _atomic_write_json(self.config_path, saved)
            return self.get_public_config(allow_local_path=allow_local_path)


class GlossaryStore:
    """Persists global user glossary at HBTRANS_DATA_DIR/global_glossary.json."""

    def __init__(self, data_dir: Path):
        self.data_dir = Path(data_dir)
        self.glossary_path = self.data_dir / "global_glossary.json"
        self._lock = threading.RLock()

    @staticmethod
    def clean_glossary(raw: dict[str, Any]) -> dict[str, str]:
        cleaned: dict[str, str] = {}
        for k, v in raw.items():
            ks = str(k).strip()
            vs = str(v).strip()
            if ks and vs:
                cleaned[ks] = vs
        return cleaned

    def get(self) -> dict[str, str]:
        with self._lock:
            if not self.glossary_path.exists():
                return {}
            try:
                data = json.loads(self.glossary_path.read_text(encoding="utf-8"))
                if isinstance(data, dict) and isinstance(data.get("glossary"), dict):
                    return self.clean_glossary(data["glossary"])
                if isinstance(data, dict):
                    return self.clean_glossary(data)
            except Exception:
                return {}
            return {}

    def set(self, glossary: dict[str, str]) -> dict[str, str]:
        with self._lock:
            cleaned = self.clean_glossary(glossary)
            _atomic_write_json(self.glossary_path, {"glossary": cleaned})
            return cleaned


class TaskStore:
    """SQLite-backed task history store (HBTRANS_DATA_DIR/hbtrans_tasks.sqlite3)."""

    def __init__(self, data_dir: Path):
        self.data_dir = Path(data_dir)
        self.db_path = self.data_dir / "hbtrans_tasks.sqlite3"
        self.tasks_root = self.data_dir / "tasks"
        self._lock = threading.RLock()
        self._initialized = False

    def task_dir(self, task_id: str) -> Path:
        return self.tasks_root / task_id

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path), timeout=30.0)
        conn.row_factory = sqlite3.Row
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def init(self) -> None:
        with self._lock:
            if self._initialized:
                return
            self.data_dir.mkdir(parents=True, exist_ok=True)
            self.tasks_root.mkdir(parents=True, exist_ok=True)
            with self._connect() as conn:
                conn.execute("PRAGMA journal_mode=WAL;")
                conn.execute(
                    """
                    CREATE TABLE IF NOT EXISTS tasks (
                        task_id TEXT PRIMARY KEY,
                        created_ts REAL NOT NULL,
                        started_ts REAL,
                        finished_ts REAL,
                        status TEXT NOT NULL,
                        record_json TEXT NOT NULL,
                        artifact_paths_json TEXT NOT NULL
                    )
                    """
                )
                conn.execute(
                    "CREATE INDEX IF NOT EXISTS idx_tasks_created_ts ON tasks (created_ts DESC)"
                )
                conn.execute(
                    "CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks (status)"
                )
                conn.commit()
            self._initialized = True

    def _ensure_init(self) -> None:
        if not self._initialized:
            self.init()

    def mark_interrupted_tasks_failed(self) -> int:
        """Mark tasks left active from a prior server run as failed."""
        self._ensure_init()
        now_ts = time.time()
        now_str = now_iso()
        placeholders = ",".join("?" for _ in ACTIVE_STATUSES)
        updated = 0
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                f"SELECT task_id, started_ts, record_json FROM tasks WHERE status IN ({placeholders})",
                tuple(ACTIVE_STATUSES),
            ).fetchall()
            for row in rows:
                record = TaskRecord.model_validate_json(row["record_json"])
                was_running = record.status in RUNNING_STATUSES
                reason = (
                    "服务重启导致运行中的任务中断"
                    if was_running
                    else "服务重启导致排队中的任务中断"
                )
                record.status = "failed"
                record.error = reason
                record.stage_message = reason
                record.finished_at = now_str
                if row["started_ts"] is not None:
                    record.elapsed_sec = round(max(0.0, now_ts - float(row["started_ts"])), 2)
                record.logs.append(f"[系统] {reason}")
                conn.execute(
                    """
                    UPDATE tasks
                    SET status = ?, finished_ts = ?, record_json = ?
                    WHERE task_id = ?
                    """,
                    ("failed", now_ts, record.model_dump_json(), record.task_id),
                )
                updated += 1
            conn.commit()
        return updated

    def create_task(
        self,
        record: TaskRecord,
        artifact_paths: dict[str, str],
        *,
        created_ts: float | None = None,
    ) -> TaskRecord:
        self._ensure_init()
        ts = time.time() if created_ts is None else created_ts
        with self._lock, self._connect() as conn:
            conn.execute(
                """
                INSERT INTO tasks (
                    task_id, created_ts, started_ts, finished_ts, status, record_json, artifact_paths_json
                )
                VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    record.task_id,
                    ts,
                    None,
                    None,
                    record.status,
                    record.model_dump_json(),
                    json.dumps(artifact_paths, ensure_ascii=False),
                ),
            )
            conn.commit()
        return record

    def _hydrate_record(self, row: sqlite3.Row) -> TaskRecord:
        record = TaskRecord.model_validate_json(row["record_json"])
        if record.status in RUNNING_STATUSES and row["started_ts"] is not None and record.finished_at is None:
            record.elapsed_sec = round(max(0.0, time.time() - float(row["started_ts"])), 2)
        return record

    def get_task(self, task_id: str) -> TaskRecord | None:
        self._ensure_init()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT started_ts, record_json FROM tasks WHERE task_id = ?",
                (task_id,),
            ).fetchone()
            if not row:
                return None
            return self._hydrate_record(row)

    def get_started_ts(self, task_id: str) -> float | None:
        self._ensure_init()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT started_ts FROM tasks WHERE task_id = ?",
                (task_id,),
            ).fetchone()
            if not row or row["started_ts"] is None:
                return None
            return float(row["started_ts"])

    def list_tasks(self, *, limit: int = 50, offset: int = 0) -> tuple[list[TaskRecord], int]:
        self._ensure_init()
        limit = max(1, min(500, int(limit)))
        offset = max(0, int(offset))
        with self._lock, self._connect() as conn:
            total_row = conn.execute("SELECT COUNT(*) AS cnt FROM tasks").fetchone()
            total = int(total_row["cnt"]) if total_row else 0
            rows = conn.execute(
                """
                SELECT started_ts, record_json
                FROM tasks
                ORDER BY created_ts DESC
                LIMIT ? OFFSET ?
                """,
                (limit, offset),
            ).fetchall()
            return [self._hydrate_record(r) for r in rows], total

    def update_task(
        self,
        record: TaskRecord,
        *,
        artifact_paths: dict[str, str] | None = None,
        started_ts: float | None = None,
        finished_ts: float | None = None,
    ) -> bool:
        self._ensure_init()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT started_ts, finished_ts, artifact_paths_json FROM tasks WHERE task_id = ?",
                (record.task_id,),
            ).fetchone()
            if not row:
                return False
            eff_started = started_ts if started_ts is not None else row["started_ts"]
            eff_finished = finished_ts if finished_ts is not None else row["finished_ts"]
            eff_paths_json = (
                json.dumps(artifact_paths, ensure_ascii=False)
                if artifact_paths is not None
                else row["artifact_paths_json"]
            )
            conn.execute(
                """
                UPDATE tasks
                SET started_ts = ?, finished_ts = ?, status = ?, record_json = ?, artifact_paths_json = ?
                WHERE task_id = ?
                """,
                (
                    eff_started,
                    eff_finished,
                    record.status,
                    record.model_dump_json(),
                    eff_paths_json,
                    record.task_id,
                ),
            )
            conn.commit()
            return True

    def get_artifact_path(self, task_id: str, artifact_key: str) -> Path | None:
        self._ensure_init()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT artifact_paths_json FROM tasks WHERE task_id = ?",
                (task_id,),
            ).fetchone()
            if not row:
                return None
            paths = json.loads(row["artifact_paths_json"])
            raw = paths.get(artifact_key)
            if not raw:
                return None
            return Path(raw)

    def get_artifact_paths(self, task_id: str) -> dict[str, str]:
        self._ensure_init()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT artifact_paths_json FROM tasks WHERE task_id = ?",
                (task_id,),
            ).fetchone()
            if not row:
                return {}
            data = json.loads(row["artifact_paths_json"])
            return data if isinstance(data, dict) else {}

    def delete_task(self, task_id: str) -> bool:
        self._ensure_init()
        with self._lock, self._connect() as conn:
            cur = conn.execute("DELETE FROM tasks WHERE task_id = ?", (task_id,))
            conn.commit()
            return cur.rowcount > 0

    def queue_counts(self) -> tuple[int, int]:
        """Return (queue_pending, queue_running)."""
        self._ensure_init()
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT status, COUNT(*) AS cnt FROM tasks WHERE status IN ('queued','parsing','glossary','translating','rendering') GROUP BY status"
            ).fetchall()
            pending = 0
            running = 0
            for r in rows:
                st = r["status"]
                cnt = int(r["cnt"])
                if st == "queued":
                    pending += cnt
                elif st in RUNNING_STATUSES:
                    running += cnt
            return pending, running

    def list_expired_terminal_task_ids(self, ttl_hours: float) -> list[str]:
        if ttl_hours <= 0:
            return []
        self._ensure_init()
        cutoff = time.time() - (ttl_hours * 3600.0)
        placeholders = ",".join("?" for _ in TERMINAL_STATUSES)
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                f"""
                SELECT task_id
                FROM tasks
                WHERE status IN ({placeholders})
                  AND COALESCE(finished_ts, created_ts) < ?
                """,
                (*tuple(TERMINAL_STATUSES), cutoff),
            ).fetchall()
            return [str(r["task_id"]) for r in rows]
