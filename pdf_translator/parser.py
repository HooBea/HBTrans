"""MinerU 4.x parser runner and artifact loader."""

from __future__ import annotations

import json
import os
import subprocess
import sys
import zipfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable

from .config import PipelineCancelledError


@dataclass
class ParsedDocument:
    pdf_path: Path
    work_dir: Path
    extracted_dir: Path
    structured_content: dict[str, Any]
    markdown_path: Path | None


def _find_mineru_kit_exe() -> str:
    scripts_dir = Path(sys.executable).parent
    for name in ("mineru-kit.exe", "mineru-kit"):
        candidate = scripts_dir / name
        if candidate.exists():
            return str(candidate)
    return "mineru-kit"


def parse_pdf_with_mineru(
    pdf_path: Path,
    work_dir: Path,
    *,
    tier: str = "standard",
    ocr_mode: str = "auto",
    pages: str = "all",
    force: bool = False,
    cancel_check: Callable[[], bool] | None = None,
) -> ParsedDocument:
    """Run MinerU 4.x `mineru-kit parse --format zip` and load structured_content.json.

    Reuses cached extracted results in `work_dir/parsed` unless `force=True`.
    """
    pdf_path = Path(pdf_path).resolve()
    if not pdf_path.exists():
        raise FileNotFoundError(f"输入 PDF 不存在: {pdf_path}")

    work_dir = Path(work_dir).resolve()
    parsed_dir = work_dir / "parsed"
    extracted_dir = parsed_dir / "extracted"
    structured_path = extracted_dir / "structured_content.json"

    if not force and structured_path.exists():
        data = json.loads(structured_path.read_text(encoding="utf-8"))
        md_path = extracted_dir / "markdown.md"
        return ParsedDocument(
            pdf_path=pdf_path,
            work_dir=work_dir,
            extracted_dir=extracted_dir,
            structured_content=data,
            markdown_path=md_path if md_path.exists() else None,
        )

    parsed_dir.mkdir(parents=True, exist_ok=True)
    exe = _find_mineru_kit_exe()
    cmd = [
        exe,
        "parse",
        str(pdf_path),
        "-o",
        str(parsed_dir),
        "--tier",
        tier,
        "--format",
        "zip",
        "--ocr-mode",
        ocr_mode,
    ]
    if pages and pages != "all":
        cmd.extend(["--pages", pages])

    env = os.environ.copy()
    env.setdefault("MINERU_MODEL_SOURCE", "modelscope")
    env["PYTHONUTF8"] = "1"

    if cancel_check and cancel_check():
        raise PipelineCancelledError("任务在 MinerU 解析前已取消。")

    if cancel_check is None:
        proc = subprocess.run(cmd, env=env, capture_output=False, check=False)
        returncode = proc.returncode
    else:
        proc = subprocess.Popen(cmd, env=env)
        try:
            while True:
                try:
                    returncode = proc.wait(timeout=0.5)
                    break
                except subprocess.TimeoutExpired:
                    if cancel_check():
                        proc.terminate()
                        try:
                            proc.wait(timeout=5)
                        except subprocess.TimeoutExpired:
                            proc.kill()
                        raise PipelineCancelledError("任务在 MinerU 解析过程中已取消。")
        except PipelineCancelledError:
            raise
        except Exception:
            if proc.poll() is None:
                proc.terminate()
            raise

    if returncode != 0:
        raise RuntimeError(f"MinerU 解析失败 (exit code {returncode})，请检查日志。")

    zip_candidates = sorted(
        parsed_dir.glob("*.zip"), key=lambda p: p.stat().st_mtime, reverse=True
    )
    if not zip_candidates:
        raise FileNotFoundError(f"未在 {parsed_dir} 中找到 MinerU 输出的 zip 文件。")

    extracted_dir.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zip_candidates[0], "r") as zf:
        zf.extractall(extracted_dir)

    if not structured_path.exists():
        # Fallback: locate nested structured_content.json if zip wrapped a subfolder
        found = list(extracted_dir.rglob("structured_content.json"))
        if not found:
            raise FileNotFoundError(f"MinerU zip 中未包含 structured_content.json: {zip_candidates[0]}")
        structured_path = found[0]
        extracted_dir = structured_path.parent

    data = json.loads(structured_path.read_text(encoding="utf-8"))
    md_path = extracted_dir / "markdown.md"
    return ParsedDocument(
        pdf_path=pdf_path,
        work_dir=work_dir,
        extracted_dir=extracted_dir,
        structured_content=data,
        markdown_path=md_path if md_path.exists() else None,
    )
