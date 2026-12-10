#!/usr/bin/env python
"""Local Gradio WebUI for MinerU + MiniMax-M4 (hoobea.cn) PDF Translation & Typesetting."""

from __future__ import annotations

import json
import shutil
import time
from pathlib import Path

import gradio as gr

from pdf_translator.config import PROJECT_ROOT, TranslatorConfig, normalize_base_url
from pdf_translator.pipeline import run_translation_pipeline

JOBS_ROOT = PROJECT_ROOT / "webui_jobs"
JOBS_ROOT.mkdir(parents=True, exist_ok=True)


def _parse_glossary_textbox(raw: str) -> dict[str, str]:
    raw = (raw or "").strip()
    if not raw:
        return {}
    if raw.startswith("{"):
        data = json.loads(raw)
        if isinstance(data, dict):
            return {str(k).strip(): str(v).strip() for k, v in data.items() if str(k).strip()}
    glossary: dict[str, str] = {}
    for line in raw.splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        for sep in ("=>", "->", "=", "：", ":"):
            if sep in line:
                k, v = line.split(sep, 1)
                k, v = k.strip(), v.strip()
                if k and v:
                    glossary[k] = v
                break
    return glossary


def run_job(
    pdf_file,
    api_key: str,
    base_url: str,
    model: str,
    target_lang: str,
    modes: list[str],
    pages: str,
    tier: str,
    concurrency: int,
    auto_glossary: bool,
    skip_references: bool,
    glossary_text: str,
):
    if pdf_file is None:
        return "请先上传一个 PDF 文件。", []

    cfg = TranslatorConfig.from_env()
    if api_key.strip():
        cfg.api_key = api_key.strip()
    if base_url.strip():
        cfg.base_url = normalize_base_url(base_url.strip())
    if model.strip():
        cfg.model = model.strip()
    if target_lang.strip():
        cfg.target_lang = target_lang.strip()
    cfg.mineru_tier = tier
    cfg.concurrency = max(1, int(concurrency))
    cfg.auto_glossary = bool(auto_glossary)
    cfg.skip_references = bool(skip_references)

    src_path = Path(pdf_file)
    job_dir = JOBS_ROOT / f"{src_path.stem}_{int(time.time())}"
    job_dir.mkdir(parents=True, exist_ok=True)
    local_pdf = job_dir / src_path.name
    shutil.copy2(src_path, local_pdf)

    logs: list[str] = []

    def _log(msg: str) -> None:
        logs.append(msg)

    try:
        custom_glossary = _parse_glossary_textbox(glossary_text)
        result = run_translation_pipeline(
            local_pdf,
            job_dir,
            cfg,
            modes=set(modes or ["reflow_bilingual", "fixed"]),
            pages=(pages or "all").strip(),
            custom_glossary=custom_glossary,
            progress_cb=_log,
        )
        download_files = [
            str(p)
            for k, p in result.outputs.items()
            if k != "structured_json" and p.exists()
        ]
        summary = "\n".join(logs)
        return summary, download_files
    except Exception as exc:
        logs.append(f"[失败] {exc}")
        return "\n".join(logs), []


def create_app() -> gr.Blocks:
    defaults = TranslatorConfig.from_env()

    with gr.Blocks(title="MinerU + MiniMax-M4 PDF 翻译排版工作台") as demo:
        gr.Markdown(
            "# MinerU + MiniMax-M4 本地 PDF 翻译与双轨排版工作台\n"
            "支持 **流式重排（Typst + 矢量公式）** 与 **原版排版 / 左右双语对照（PyMuPDF）**，默认对接 `https://hoobea.cn/v1` (`minimax-m4`)。"
        )
        with gr.Row():
            with gr.Column(scale=1):
                pdf_in = gr.File(label="上传 PDF 文档", file_types=[".pdf"], type="filepath")
                modes_in = gr.CheckboxGroup(
                    label="输出排版模式",
                    choices=[
                        ("流式上下双语重排 PDF（推荐精读）", "reflow_bilingual"),
                        ("流式纯译文重排 PDF", "reflow_translated"),
                        ("原版排版译文 PDF", "fixed"),
                        ("原版左右对照双语 PDF", "bilingual_side"),
                        ("原版逐页交替双语 PDF", "bilingual_interleaved"),
                        ("译文 & 双语 Markdown", "markdown"),
                    ],
                    value=["reflow_bilingual", "fixed", "bilingual_side", "markdown"],
                )
                with gr.Row():
                    target_lang_in = gr.Textbox(label="目标语言", value=defaults.target_lang)
                    pages_in = gr.Textbox(label="页码范围（all 或 1-5,8）", value="all")
                    tier_in = gr.Dropdown(label="MinerU 解析档位", choices=["standard", "basic", "flash"], value="standard")

                with gr.Accordion("模型 API 与高级设置", open=True):
                    base_url_in = gr.Textbox(label="API Base URL", value=defaults.base_url)
                    model_in = gr.Textbox(label="模型名称", value=defaults.model)
                    api_key_in = gr.Textbox(
                        label="API Key（留空则自动读取 .env 中的 LLM_API_KEY）",
                        value="",
                        type="password",
                        placeholder="sk-...",
                    )
                    with gr.Row():
                        concurrency_in = gr.Slider(label="并发数", minimum=1, maximum=12, step=1, value=defaults.concurrency)
                        auto_glossary_in = gr.Checkbox(label="自动抽取术语表", value=defaults.auto_glossary)
                        skip_ref_in = gr.Checkbox(label="跳过参考文献", value=False)
                    glossary_in = gr.Textbox(
                        label="自定义术语表（每行：原文 => 译文，或 JSON）",
                        lines=4,
                        placeholder="HPLC => HPLC\nsimvastatin => 辛伐他汀",
                    )

                run_btn = gr.Button("开始解析、翻译并排版", variant="primary")

            with gr.Column(scale=1):
                log_out = gr.Textbox(label="执行日志", lines=18, interactive=False)
                files_out = gr.File(label="下载生成结果（PDF / Markdown / 术语表）")

        run_btn.click(
            fn=run_job,
            inputs=[
                pdf_in,
                api_key_in,
                base_url_in,
                model_in,
                target_lang_in,
                modes_in,
                pages_in,
                tier_in,
                concurrency_in,
                auto_glossary_in,
                skip_ref_in,
                glossary_in,
            ],
            outputs=[log_out, files_out],
        )
    return demo


if __name__ == "__main__":
    app = create_app()
    app.launch(server_name="127.0.0.1", server_port=7866, inbrowser=False)
