#!/usr/bin/env python
"""CLI entry point: MinerU + MiniMax-M4 (hoobea.cn) -> Reflow & Fixed-Layout PDF Translator."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from pdf_translator.config import TranslatorConfig, normalize_base_url
from pdf_translator.pipeline import load_glossary_file, run_translation_pipeline

ALL_MODES = [
    "reflow_bilingual",
    "reflow_translated",
    "fixed",
    "bilingual_side",
    "bilingual_interleaved",
    "markdown",
]


def build_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(
        description="基于 MinerU + 大模型 API 的 PDF 翻译与双轨排版工具（默认 hoobea.cn / minimax-m4）"
    )
    p.add_argument("pdf", type=Path, help="待翻译的 PDF 文件路径")
    p.add_argument(
        "-o",
        "--output",
        type=Path,
        default=None,
        help="输出目录（默认在 PDF 同级目录创建 <文件名>_translated）",
    )
    p.add_argument(
        "-m",
        "--modes",
        nargs="+",
        choices=ALL_MODES + ["all"],
        default=["reflow_bilingual", "reflow_translated", "fixed", "bilingual_side", "markdown"],
        help="选择输出排版模式（默认同时生成流式双语、流式纯译文、原版排版、左右对照与 Markdown）",
    )
    p.add_argument("--lang", default=None, help="目标语言（默认 读取 .env 或 简体中文）")
    p.add_argument("--model", default=None, help="模型名称（默认 minimax-m4）")
    p.add_argument("--base-url", default=None, help="API 请求地址（默认 https://hoobea.cn/v1）")
    p.add_argument("--api-key", default=None, help="API Key（也可直接配置在 .env 的 LLM_API_KEY）")
    p.add_argument("--pages", default="all", help="PDF 页码范围，如 '1-5,8' 或 'all'")
    p.add_argument("--tier", default="standard", choices=["flash", "basic", "standard"], help="MinerU 解析档位")
    p.add_argument("--ocr-mode", default="auto", choices=["auto", "txt", "ocr"], help="MinerU OCR 模式")
    p.add_argument("--concurrency", type=int, default=None, help="LLM 并发请求数（默认 4）")
    p.add_argument("--glossary", type=Path, default=None, help="自定义术语表 JSON 文件路径")
    p.add_argument("--no-auto-glossary", action="store_true", help="关闭自动术语表抽取")
    p.add_argument("--skip-references", action="store_true", help="跳过参考文献不翻译")
    p.add_argument("--translate-fixed-tables", action="store_true", help="在原版排版 PDF 中也强制重绘翻译后的表格体（默认保留原三线表仅翻译表题/表注）")
    p.add_argument("--force-parse", action="store_true", help="忽略已有 MinerU 解析缓存，强制重新解析")
    p.add_argument("--no-cache", action="store_true", help="不使用本地 SQLite 翻译缓存")
    return p


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    cfg = TranslatorConfig.from_env()

    if args.lang:
        cfg.target_lang = args.lang
    if args.model:
        cfg.model = args.model
    if args.base_url:
        cfg.base_url = normalize_base_url(args.base_url)
    if args.api_key:
        cfg.api_key = args.api_key.strip()
    if args.concurrency:
        cfg.concurrency = max(1, args.concurrency)
    if args.no_auto_glossary:
        cfg.auto_glossary = False
    if args.skip_references:
        cfg.skip_references = True
    if args.translate_fixed_tables:
        cfg.fixed_translate_tables = True
    cfg.mineru_tier = args.tier
    cfg.mineru_ocr_mode = args.ocr_mode

    modes = set(ALL_MODES) if "all" in args.modes else set(args.modes)
    pdf_path: Path = args.pdf.resolve()
    out_dir = args.output.resolve() if args.output else pdf_path.parent / f"{pdf_path.stem}_translated"
    custom_glossary = load_glossary_file(args.glossary) if args.glossary else None

    try:
        res = run_translation_pipeline(
            pdf_path,
            out_dir,
            cfg,
            modes=modes,
            pages=args.pages,
            custom_glossary=custom_glossary,
            force_parse=args.force_parse,
            use_cache=not args.no_cache,
        )
    except Exception as exc:
        print(f"\n[错误] {exc}", file=sys.stderr)
        return 1

    print("\n=== 生成文件清单 ===")
    for k, path in res.outputs.items():
        print(f"  - {k}: {path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
