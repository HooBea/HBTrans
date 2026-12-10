"""End-to-end PDF translation pipeline: MinerU -> LLM Translator -> Reflow & Fixed-Layout Outputs."""

from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from .config import PipelineCancelledError, TranslatorConfig
from .parser import parse_pdf_with_mineru
from .render_fixed import merge_bilingual_pdf, render_fixed_layout_pdf
from .render_reflow import export_markdown, render_reflow_pdf
from .translator import DocumentTranslator, TranslationStats


@dataclass
class PipelineResult:
    output_dir: Path
    stats: TranslationStats
    glossary: dict[str, str]
    outputs: dict[str, Path] = field(default_factory=dict)
    elapsed_sec: float = 0.0


def load_glossary_file(path: Path | None) -> dict[str, str]:
    if not path:
        return {}
    p = Path(path)
    if not p.exists():
        raise FileNotFoundError(f"术语表文件不存在: {p}")
    data = json.loads(p.read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("术语表 JSON 必须是 {\"原文\": \"译文\"} 对象格式。")
    return {str(k).strip(): str(v).strip() for k, v in data.items() if str(k).strip() and str(v).strip()}


def run_translation_pipeline(
    pdf_path: Path,
    output_dir: Path,
    config: TranslatorConfig,
    *,
    modes: set[str] | None = None,
    pages: str = "all",
    custom_glossary: dict[str, str] | None = None,
    force_parse: bool = False,
    use_cache: bool = True,
    mock_fn: Callable[[str], str] | None = None,
    progress_cb: Callable[[str], None] | None = None,
    stage_cb: Callable[[str, int, str], None] | None = None,
    cancel_check: Callable[[], bool] | None = None,
) -> PipelineResult:
    """Execute full PDF parse -> translate -> typeset workflow.

    Supported `modes`:
      - "reflow_bilingual": Typst 逐段上下双语流式重排 PDF
      - "reflow_translated": Typst 纯译文流式重排 PDF
      - "fixed": PyMuPDF 原版排版译文 PDF
      - "bilingual_side": 原版左右对照双语 PDF
      - "bilingual_interleaved": 原版逐页交替双语 PDF
      - "markdown": 译文与双语 Markdown
    """
    t0 = time.perf_counter()
    log = progress_cb or (lambda msg: print(msg, flush=True))

    def _stage(status: str, progress: int, message: str) -> None:
        if stage_cb is not None:
            stage_cb(status, progress, message)

    def _check_cancelled() -> None:
        if cancel_check is not None and cancel_check():
            raise PipelineCancelledError("任务已取消。")

    selected_modes = set(
        modes
        or {
            "reflow_bilingual",
            "reflow_translated",
            "fixed",
            "bilingual_side",
            "markdown",
        }
    )

    pdf_path = Path(pdf_path).resolve()
    output_dir = Path(output_dir).resolve()
    output_dir.mkdir(parents=True, exist_ok=True)
    stem = pdf_path.stem

    _check_cancelled()

    # 1. MinerU Parse (10% -> 30%)
    _stage("parsing", 10, f"正在使用 MinerU ({config.mineru_tier}) 解析 PDF...")
    log(f"[1/3] 正在使用 MinerU ({config.mineru_tier}) 解析 PDF: {pdf_path.name} ...")
    parsed = parse_pdf_with_mineru(
        pdf_path,
        output_dir,
        tier=config.mineru_tier,
        ocr_mode=config.mineru_ocr_mode,
        pages=pages,
        force=force_parse,
        cancel_check=cancel_check,
    )
    page_count = len(parsed.structured_content.get("pages", []))
    log(f"[1/3] MinerU 解析完成，共 {page_count} 页。")
    _stage("parsing", 30, f"MinerU 解析完成（共 {page_count} 页）")
    _check_cancelled()

    # 2. Glossary (30% -> 35%) + LLM Translate (35% -> 82%)
    log(
        f"[2/3] 正在调用 {config.model} ({config.base_url}) 翻译为 {config.target_lang} ..."
        if mock_fn is None
        else "[2/3] 正在以本地模拟模式运行翻译管线..."
    )
    translator = DocumentTranslator(
        config,
        custom_glossary=custom_glossary,
        use_cache=use_cache,
        progress_cb=log,
        stage_cb=stage_cb,
        cancel_check=cancel_check,
    )
    translated_structured, stats, glossary = translator.translate_structured(
        parsed.structured_content,
        mock_fn=mock_fn,
    )
    _check_cancelled()

    outputs: dict[str, Path] = {}
    tr_json_path = output_dir / f"{stem}_translated_structured.json"
    tr_json_path.write_text(
        json.dumps(translated_structured, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    outputs["structured_json"] = tr_json_path

    if glossary:
        gloss_path = output_dir / f"{stem}_glossary.json"
        gloss_path.write_text(
            json.dumps(glossary, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        outputs["glossary_json"] = gloss_path

    log(
        f"[2/3] 翻译完成：总片段 {stats.total_items}，API 翻译 {stats.api_translated}，"
        f"缓存命中 {stats.cache_hits}，回退原文 {stats.fallbacks}。"
    )
    _stage("translating", 82, f"翻译完成（共 {stats.total_items} 个片段）")

    # 3. Render Typeset Outputs (82% -> 98%)
    _check_cancelled()
    log("[3/3] 正在生成排版成品...")
    need_fixed = bool(selected_modes & {"fixed", "bilingual_side", "bilingual_interleaved"})
    render_steps: list[str] = []
    if "markdown" in selected_modes:
        render_steps.append("markdown")
    if "reflow_bilingual" in selected_modes:
        render_steps.append("reflow_bilingual")
    if "reflow_translated" in selected_modes:
        render_steps.append("reflow_translated")
    if need_fixed:
        render_steps.append("fixed")
        if "bilingual_side" in selected_modes:
            render_steps.append("bilingual_side")
        if "bilingual_interleaved" in selected_modes:
            render_steps.append("bilingual_interleaved")

    total_renders = max(len(render_steps), 1)
    done_renders = 0

    def _render_progress(label: str) -> None:
        pct = 82 + int(round((done_renders / total_renders) * 16))
        _stage("rendering", min(98, pct), label)

    _stage("rendering", 82, "正在生成排版成品...")

    if "markdown" in selected_modes:
        _check_cancelled()
        _render_progress("正在导出 Markdown 文档...")
        md_tr = export_markdown(
            translated_structured, output_dir / f"{stem}_translated.md", bilingual=False
        )
        md_bi = export_markdown(
            translated_structured, output_dir / f"{stem}_bilingual.md", bilingual=True
        )
        outputs["markdown_translated"] = md_tr
        outputs["markdown_bilingual"] = md_bi
        done_renders += 1
        _render_progress("Markdown 导出完成")

    if "reflow_bilingual" in selected_modes:
        _check_cancelled()
        _render_progress("正在渲染流式双语重排 PDF...")
        p = render_reflow_pdf(
            translated_structured,
            parsed.extracted_dir,
            output_dir / f"{stem}_reflow_bilingual.pdf",
            bilingual=True,
        )
        outputs["reflow_bilingual_pdf"] = p
        log(f"  ✓ 流式双语重排 PDF: {p.name}")
        done_renders += 1
        _render_progress("流式双语重排 PDF 渲染完成")

    if "reflow_translated" in selected_modes:
        _check_cancelled()
        _render_progress("正在渲染流式纯译文 PDF...")
        p = render_reflow_pdf(
            translated_structured,
            parsed.extracted_dir,
            output_dir / f"{stem}_reflow_translated.pdf",
            bilingual=False,
        )
        outputs["reflow_translated_pdf"] = p
        log(f"  ✓ 流式纯译文 PDF: {p.name}")
        done_renders += 1
        _render_progress("流式纯译文 PDF 渲染完成")

    if need_fixed:
        _check_cancelled()
        _render_progress("正在渲染原版排版译文 PDF...")
        fixed_pdf = render_fixed_layout_pdf(
            pdf_path,
            translated_structured,
            output_dir / f"{stem}_fixed_translated.pdf",
            translate_tables=config.fixed_translate_tables,
        )
        outputs["fixed_translated_pdf"] = fixed_pdf
        log(f"  ✓ 原版排版译文 PDF: {fixed_pdf.name}")
        done_renders += 1
        _render_progress("原版排版译文 PDF 渲染完成")

        if "bilingual_side" in selected_modes:
            _check_cancelled()
            _render_progress("正在合成左右对照双语 PDF...")
            side_pdf = merge_bilingual_pdf(
                pdf_path,
                fixed_pdf,
                output_dir / f"{stem}_bilingual_side_by_side.pdf",
                mode="side_by_side",
            )
            outputs["bilingual_side_pdf"] = side_pdf
            log(f"  ✓ 原版左右对照 PDF: {side_pdf.name}")
            done_renders += 1
            _render_progress("左右对照双语 PDF 合成完成")

        if "bilingual_interleaved" in selected_modes:
            _check_cancelled()
            _render_progress("正在合成逐页交替双语 PDF...")
            inter_pdf = merge_bilingual_pdf(
                pdf_path,
                fixed_pdf,
                output_dir / f"{stem}_bilingual_interleaved.pdf",
                mode="interleaved",
            )
            outputs["bilingual_interleaved_pdf"] = inter_pdf
            log(f"  ✓ 原版逐页交替 PDF: {inter_pdf.name}")
            done_renders += 1
            _render_progress("逐页交替双语 PDF 合成完成")

    elapsed = time.perf_counter() - t0
    log(f"全部完成！总耗时 {elapsed:.1f}s，输出目录: {output_dir}")
    _stage("completed", 100, f"全部完成（耗时 {elapsed:.1f}s）")
    return PipelineResult(
        output_dir=output_dir,
        stats=stats,
        glossary=glossary,
        outputs=outputs,
        elapsed_sec=elapsed,
    )
