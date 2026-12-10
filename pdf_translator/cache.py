"""SQLite translation cache keyed by content + model + target language + glossary."""

from __future__ import annotations

import hashlib
import json
import sqlite3
import time
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator


class TranslationCache:
    def __init__(self, db_path: Path):
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_db()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path), timeout=30)
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _init_db(self) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS translations (
                    cache_key TEXT PRIMARY KEY,
                    model TEXT NOT NULL,
                    target_lang TEXT NOT NULL,
                    source_text TEXT NOT NULL,
                    translated_text TEXT NOT NULL,
                    created_at REAL NOT NULL
                )
                """
            )
            conn.commit()

    @staticmethod
    def make_key(
        source_text: str,
        model: str,
        target_lang: str,
        hit_glossary: dict[str, str] | None = None,
    ) -> str:
        payload = json.dumps(
            {
                "s": source_text,
                "m": model,
                "l": target_lang,
                "g": sorted((hit_glossary or {}).items()),
            },
            ensure_ascii=False,
            separators=(",", ":"),
        )
        return hashlib.sha256(payload.encode("utf-8")).hexdigest()

    def get(self, key: str) -> str | None:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT translated_text FROM translations WHERE cache_key = ?", (key,)
            ).fetchone()
            return row[0] if row else None

    def set(
        self,
        key: str,
        model: str,
        target_lang: str,
        source_text: str,
        translated_text: str,
    ) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                INSERT OR REPLACE INTO translations
                (cache_key, model, target_lang, source_text, translated_text, created_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (key, model, target_lang, source_text, translated_text, time.time()),
            )
            conn.commit()

    def count(self) -> int:
        with self._connect() as conn:
            row = conn.execute("SELECT COUNT(*) FROM translations").fetchone()
            return int(row[0]) if row else 0
