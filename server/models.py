"""Pydantic schemas strictly matching API_CONTRACT.md."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field

TaskStatus = Literal[
    "queued",
    "parsing",
    "glossary",
    "translating",
    "rendering",
    "completed",
    "failed",
    "cancelled",
]

TERMINAL_STATUSES: frozenset[str] = frozenset({"completed", "failed", "cancelled"})
RUNNING_STATUSES: frozenset[str] = frozenset({"parsing", "glossary", "translating", "rendering"})
ACTIVE_STATUSES: frozenset[str] = frozenset({"queued", "parsing", "glossary", "translating", "rendering"})

VALID_MODES: tuple[str, ...] = (
    "fixed",
    "reflow_bilingual",
    "reflow_translated",
    "bilingual_side",
    "bilingual_interleaved",
    "markdown",
)
VALID_MODES_SET: frozenset[str] = frozenset(VALID_MODES)
DEFAULT_TASK_MODES: list[str] = ["fixed", "reflow_bilingual"]

VALID_TIERS: frozenset[str] = frozenset({"standard", "basic", "flash"})
VALID_OCR_MODES: frozenset[str] = frozenset({"auto", "ocr", "txt"})


class HealthResponse(BaseModel):
    status: str = "ok"
    service: str = "HBTrans"
    version: str = "1.0.0"
    auth_required: bool = False
    gpu_available: bool = False
    gpu_name: str | None = None
    default_model: str
    default_target_lang: str
    queue_pending: int = 0
    queue_running: int = 0
    allow_local_path: bool = True


class ServerConfigResponse(BaseModel):
    base_url: str
    model: str
    target_lang: str
    concurrency: int
    temperature: float
    timeout: float
    auto_glossary: bool
    skip_references: bool
    fixed_translate_tables: bool
    mineru_tier: str
    mineru_ocr_mode: str
    api_key_configured: bool
    api_key_preview: str
    allow_local_path: bool


class ServerConfigUpdate(BaseModel):
    base_url: str | None = None
    model: str | None = None
    api_key: str | None = None
    target_lang: str | None = None
    concurrency: int | None = Field(default=None, ge=1, le=64)
    temperature: float | None = Field(default=None, ge=0.0, le=2.0)
    timeout: float | None = Field(default=None, gt=0.0, le=3600.0)
    auto_glossary: bool | None = None
    skip_references: bool | None = None
    fixed_translate_tables: bool | None = None
    mineru_tier: str | None = None
    mineru_ocr_mode: str | None = None


class GlossaryPayload(BaseModel):
    glossary: dict[str, str] = Field(default_factory=dict)


class ArtifactInfo(BaseModel):
    key: str
    filename: str
    size: int
    content_type: str
    url: str


class TaskStats(BaseModel):
    total_items: int = 0
    cache_hits: int = 0
    api_translated: int = 0
    fallbacks: int = 0
    glossary_terms: int = 0


class TaskRecord(BaseModel):
    task_id: str
    filename: str
    status: TaskStatus = "queued"
    progress: int = Field(default=0, ge=0, le=100)
    stage_message: str = "任务已入队，等待处理..."
    modes: list[str] = Field(default_factory=lambda: list(DEFAULT_TASK_MODES))
    target_lang: str = "简体中文"
    created_at: str
    started_at: str | None = None
    finished_at: str | None = None
    elapsed_sec: float = 0.0
    error: str | None = None
    source_client: str = "web"
    source_meta: dict[str, Any] = Field(default_factory=dict)
    stats: TaskStats | None = None
    glossary: dict[str, str] = Field(default_factory=dict)
    artifacts: dict[str, ArtifactInfo] = Field(default_factory=dict)
    logs: list[str] = Field(default_factory=list)


class TaskListResponse(BaseModel):
    tasks: list[TaskRecord]
    total: int


class DeleteTaskResponse(BaseModel):
    deleted: bool = True
    task_id: str
