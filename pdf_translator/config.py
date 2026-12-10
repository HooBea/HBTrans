"""Configuration loader for PDF Translator."""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from dotenv import load_dotenv

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_ENV_PATH = PROJECT_ROOT / ".env"
DEFAULT_CACHE_PATH = PROJECT_ROOT / "translation_cache.sqlite3"


class PipelineCancelledError(RuntimeError):
    """Raised when a translation job is cancelled mid-flight."""


def normalize_base_url(url: str) -> str:
    url = (url or "").strip().rstrip("/")
    if not url:
        return "https://hoobea.cn/v1"
    # Auto-append /v1 if user only provides bare domain like https://hoobea.cn
    if url.count("/") == 2 and not url.endswith("/v1"):
        return f"{url}/v1"
    return url


@dataclass
class TranslatorConfig:
    api_key: str = ""
    base_url: str = "https://hoobea.cn/v1"
    model: str = "minimax-m4"
    target_lang: str = "简体中文"
    concurrency: int = 4
    temperature: float = 0.2
    timeout: float = 180.0
    max_batch_chars: int = 1200
    max_batch_items: int = 5
    auto_glossary: bool = True
    skip_types: set[str] = field(
        default_factory=lambda: {
            "equation",
            "code",
            "page_number",
            "header",
            "footer",
            "aside_text",
        }
    )
    skip_references: bool = False
    fixed_translate_tables: bool = False
    mineru_tier: str = "standard"
    mineru_ocr_mode: str = "auto"
    cache_path: Path = DEFAULT_CACHE_PATH

    @classmethod
    def from_env(cls, env_path: Path | None = None) -> "TranslatorConfig":
        load_dotenv(env_path or DEFAULT_ENV_PATH, override=False)
        skip_types = {"equation", "code", "page_number", "header", "footer", "aside_text"}
        return cls(
            api_key=os.getenv("LLM_API_KEY", "").strip(),
            base_url=normalize_base_url(os.getenv("LLM_BASE_URL", "https://hoobea.cn/v1")),
            model=os.getenv("LLM_MODEL", "minimax-m4").strip() or "minimax-m4",
            target_lang=os.getenv("TARGET_LANG", "简体中文").strip() or "简体中文",
            concurrency=max(1, int(os.getenv("LLM_CONCURRENCY", "4"))),
            temperature=float(os.getenv("LLM_TEMPERATURE", "0.2")),
            timeout=float(os.getenv("LLM_TIMEOUT", "180")),
            auto_glossary=os.getenv("LLM_AUTO_GLOSSARY", "true").lower() in {"1", "true", "yes"},
            skip_types=skip_types,
            cache_path=DEFAULT_CACHE_PATH,
        )
