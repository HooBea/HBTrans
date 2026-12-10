"""Async LLM translation layer tailored for MinerU structured_content.json (MiniMax-M4 / OpenAI-compatible)."""

from __future__ import annotations

import asyncio
import copy
import re
from dataclasses import dataclass
from typing import Any, Callable

from bs4 import BeautifulSoup
from openai import AsyncOpenAI

from .cache import TranslationCache
from .config import PipelineCancelledError, TranslatorConfig
from .math_utils import HTML_INLINE_RE, MATH_TOKEN_RE

THINK_TAG_RE = re.compile(r"<think>[\s\S]*?</think>", re.IGNORECASE)
URL_RE = re.compile(r"https?://[^\s<>()\[\]]+")
REDUNDANT_MD_LINK_RE = re.compile(r"\[([^\]]+)\]\((?:mailto:)?([^)]+)\)")
LEAKED_META_RE = re.compile(
    r"(\?\s*no,\s*(?:translate|wait|keep)|let me (?:re-?)?translate|here is the translation"
    r"|wait,\s*(?:no|let me|should i|i need)|</?think>|</?b(?:\s+id=|>))",
    re.IGNORECASE,
)
PROTECT_TOKEN_RE = re.compile(
    r"(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|(?<!\\)\$(?!\$)(?:\\.|[^$\n])+?(?<!\\)\$|\\\([\s\S]+?\\\)"
    r"|<(?:sup|sub)>[\s\S]*?</(?:sup|sub)>"
    r"|https?://[^\s<>()\[\]]+"
    r"|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})",
    re.IGNORECASE,
)
BLOCK_OUT_RE = re.compile(r'<b\s+id="([^"]+)">([\s\S]*?)</b>')
MD_FENCE_RE = re.compile(r"^```[a-zA-Z]*\s*|\s*```$")
PURE_SYMBOL_RE = re.compile(r"^[\d\s.,;:()\[\]{}\-–—+*/=%<>°±×÷µα-ωΑ-Ω#]+$")

TRANSLATABLE_BLOCK_TYPES = {
    "doc_title",
    "paragraph_title",
    "text",
    "list",
    "aside_text",
    "page_footnote",
    "index",
    "ref_text",
    "header",
    "footer",
}

VISUAL_BLOCK_TYPES = {"image", "chart", "table", "code"}

SYSTEM_PROMPT_TEMPLATE = """你是精通学术论文与专业文档的翻译专家。请将用户输入中每个 <b id="...">...</b> 内的文本翻译为自然、准确、地道的{target_lang}。

严格遵守以下规则：
1. 必须按完全相同的数量和相同的 id 返回 <b id="...">译文</b>，严禁合并、拆分、遗漏或重排任何块。
2. 原样保留所有形如 <m0/>、<m1/> 的占位符，绝对不要修改、删除、增造或翻译它们，并保持它们在句中的合理语法位置。
3. 保留 Markdown 轻量行内格式（如 **加粗**、*斜体*），不要破坏原有编号或列表标记。
4. <context> 和 <glossary> 仅作语境与术语参考，绝不要翻译或输出它们。
5. 如果某块仅包含专有缩写、单个字母编号（如 A、B）或无需翻译的内容，保持原样输出即可。
6. 直接输出 <b id="...">...</b> 序列，不要添加任何解释、前缀、总结或 Markdown 代码块围栏。"""

GLOSSARY_SYSTEM_PROMPT = """你是学术术语提取专家。根据提供的文档标题、小标题和开头段落，提取 10~25 个最核心的专业术语或缩写，给出其在{target_lang}中的规范译法（行业通用英文缩写可保留英文，如 HPLC => HPLC）。
每行严格输出一条，格式为：
原文术语 => 目标译法
不要输出任何序号、解释或额外文字。"""


@dataclass
class TranslationItem:
    item_id: str
    text: str
    kind: str  # "block" | "caption" | "footnote" | "table_cell"
    page_idx: int
    block_idx: int
    sub_idx: int = -1
    hint: str = ""


@dataclass
class TranslationStats:
    total_items: int = 0
    cache_hits: int = 0
    api_translated: int = 0
    fallbacks: int = 0
    glossary_terms: int = 0


def strip_thinking(text: str) -> str:
    """Remove <think>...</think> reasoning traces (e.g. from minimax-m4) and outer code fences."""
    cleaned = THINK_TAG_RE.sub("", text or "").strip()
    if cleaned.startswith("```"):
        cleaned = MD_FENCE_RE.sub("", cleaned).strip()
    return cleaned


def should_skip_text(text: str) -> bool:
    s = (text or "").strip()
    if not s:
        return True
    # Single-letter figure panel labels ("A", "B") or pure numbers/symbols
    if len(s) <= 2 and s.isascii() and (s.isupper() or s.isdigit()):
        return True
    if PURE_SYMBOL_RE.match(s):
        return True
    return False


def has_meta_leak(text: str) -> bool:
    """Detect reasoning-model inner monologue or stray XML tags leaked into translated output."""
    if not text:
        return True
    if LEAKED_META_RE.search(text):
        return True
    if re.search(r"<m\d+\s*/>", text):
        return True
    return False


def _clean_redundant_md_links(text: str) -> str:
    """Unwrap noisy MinerU markdown links like [foo@bar.com](mailto:foo@bar.com) or [https://...](https://...)."""
    def _repl(m: re.Match[str]) -> str:
        label, target = m.group(1).strip(), m.group(2).strip()
        if label.lower() == target.lower() or target.lower().startswith("mailto:"):
            return label
        return m.group(0)
    return REDUNDANT_MD_LINK_RE.sub(_repl, text)


def protect_inline_tokens(text: str) -> tuple[str, dict[str, str]]:
    """Replace inline LaTeX math, HTML sup/sub tags, emails, and URLs with <m0/> placeholders in strict left-to-right order."""
    text = _clean_redundant_md_links(text)
    mapping: dict[str, str] = {}

    def _stash(match: re.Match[str]) -> str:
        token = match.group(0)
        tag = f"<m{len(mapping)}/>"
        mapping[tag] = token
        return tag

    protected = PROTECT_TOKEN_RE.sub(_stash, text)
    return protected, mapping


def restore_inline_tokens(text: str, mapping: dict[str, str]) -> tuple[str, bool]:
    """Restore <m0/> placeholders; return (restored_text, all_preserved)."""
    if not mapping:
        return text, True
    # Tolerate minor LLM spacing like "<m0 />"
    normalized = re.sub(r"<m(\d+)\s*/>", r"<m\1/>", text)
    ok = all(tag in normalized for tag in mapping)
    for tag, raw in mapping.items():
        normalized = normalized.replace(tag, raw)
    return normalized, ok


def _parse_glossary_lines(raw: str) -> dict[str, str]:
    terms: dict[str, str] = {}
    for line in strip_thinking(raw).splitlines():
        line = line.strip().lstrip("-*•0123456789. ")
        if "=>" in line:
            src, dst = line.split("=>", 1)
        elif "->" in line:
            src, dst = line.split("->", 1)
        elif "：" in line and len(line.split("：", 1)[0]) <= 50:
            src, dst = line.split("：", 1)
        else:
            continue
        src, dst = src.strip(" `\"'"), dst.strip(" `\"'")
        if 2 <= len(src) <= 80 and dst:
            terms[src] = dst
    return terms


class DocumentTranslator:
    def __init__(
        self,
        config: TranslatorConfig,
        *,
        custom_glossary: dict[str, str] | None = None,
        use_cache: bool = True,
        progress_cb: Callable[[str], None] | None = None,
        stage_cb: Callable[[str, int, str], None] | None = None,
        cancel_check: Callable[[], bool] | None = None,
    ):
        self.config = config
        self.custom_glossary = dict(custom_glossary or {})
        self.cache = TranslationCache(config.cache_path) if use_cache else None
        self.progress_cb = progress_cb or (lambda msg: None)
        self.stage_cb = stage_cb
        self.cancel_check = cancel_check
        self._client: AsyncOpenAI | None = None

    def _emit_stage(self, status: str, progress: int, message: str) -> None:
        if self.stage_cb is not None:
            self.stage_cb(status, progress, message)

    def _check_cancelled(self) -> None:
        if self.cancel_check is not None and self.cancel_check():
            raise PipelineCancelledError("任务在翻译过程中已取消。")

    def _get_client(self) -> AsyncOpenAI:
        if self._client is None:
            if not self.config.api_key:
                raise ValueError(
                    "未配置 LLM_API_KEY。请在 C:\\Users\\Administrator\\mineru-env\\.env 中填写 "
                    "LLM_API_KEY，或通过命令行参数 --api-key 传入。"
                )
            self._client = AsyncOpenAI(
                api_key=self.config.api_key,
                base_url=self.config.base_url,
                timeout=self.config.timeout,
                max_retries=0,
            )
        return self._client

    async def _chat_with_retry(
        self,
        messages: list[dict[str, str]],
        *,
        temperature: float | None = None,
        max_attempts: int = 4,
    ) -> str:
        client = self._get_client()
        temp = self.config.temperature if temperature is None else temperature
        # Some MiniMax gateways reject temperature <= 0
        temp = min(max(temp, 0.05), 1.0)
        last_err: Exception | None = None
        for attempt in range(max_attempts):
            try:
                # Use streaming so reasoning models (e.g. minimax-m4) keep HTTP connections active
                stream = await client.chat.completions.create(
                    model=self.config.model,
                    temperature=temp,
                    messages=messages,
                    stream=True,
                )
                parts: list[str] = []
                async for chunk in stream:
                    if not chunk.choices:
                        continue
                    delta = chunk.choices[0].delta
                    piece = getattr(delta, "content", None)
                    if piece:
                        parts.append(piece)
                content = "".join(parts)
                return strip_thinking(content)
            except Exception as exc:
                last_err = exc
                err_str = str(exc).lower()
                # Do not retry auth / invalid model errors
                if any(k in err_str for k in ("401", "invalid_api_key", "unauthorized", "model_not_found")):
                    raise
                delay = min(2.0 * (2**attempt), 20.0)
                self.progress_cb(
                    f"[重试 {attempt + 1}/{max_attempts}] API 调用异常 ({type(exc).__name__}): {exc}，{delay:.0f}s 后重试..."
                )
                await asyncio.sleep(delay)
        raise RuntimeError(f"LLM API 连续失败 {max_attempts} 次: {last_err}")

    async def extract_auto_glossary(self, structured: dict[str, Any]) -> dict[str, str]:
        """Single-pass lightweight glossary extraction from title, headings, and opening text."""
        snippets: list[str] = []
        doc_title = (structured.get("metadata") or {}).get("document", {}).get("title")
        if doc_title:
            snippets.append(f"Title: {doc_title}")

        char_budget = 2600
        for page in structured.get("pages", []):
            for blk in page.get("blocks", []):
                btype = blk.get("type", "")
                text = (blk.get("content") or "").strip()
                if not text:
                    continue
                if btype in {"doc_title", "paragraph_title"}:
                    snippets.append(f"Heading: {text}")
                elif btype == "text" and char_budget > 0:
                    take = text[:char_budget]
                    snippets.append(take)
                    char_budget -= len(take)

        sample = "\n".join(snippets)[:3500]
        if len(sample) < 80:
            return {}

        self.progress_cb(f"正在使用 {self.config.model} 抽取文档术语表...")
        try:
            raw = await self._chat_with_retry(
                [
                    {
                        "role": "system",
                        "content": GLOSSARY_SYSTEM_PROMPT.format(target_lang=self.config.target_lang),
                    },
                    {"role": "user", "content": sample},
                ],
                temperature=0.1,
                max_attempts=2,
            )
            extracted = _parse_glossary_lines(raw)
            self.progress_cb(f"自动抽取术语 {len(extracted)} 条。")
            return extracted
        except Exception as exc:
            self.progress_cb(f"术语表自动抽取跳过（不影响主翻译）: {exc}")
            return {}

    def _collect_items(
        self, structured: dict[str, Any]
    ) -> tuple[list[TranslationItem], dict[tuple[int, int], BeautifulSoup]]:
        items: list[TranslationItem] = []
        table_soups: dict[tuple[int, int], BeautifulSoup] = {}

        skip_types = set(self.config.skip_types)
        if self.config.skip_references:
            skip_types.add("ref_text")

        for p_idx, page in enumerate(structured.get("pages", [])):
            for b_idx, blk in enumerate(page.get("blocks", [])):
                btype = blk.get("type", "")
                if btype in skip_types:
                    continue

                if btype in TRANSLATABLE_BLOCK_TYPES:
                    text = (blk.get("content") or "").strip()
                    if not should_skip_text(text):
                        items.append(
                            TranslationItem(
                                item_id=f"p{p_idx}_b{b_idx}",
                                text=text,
                                kind="block",
                                page_idx=p_idx,
                                block_idx=b_idx,
                                hint=btype,
                            )
                        )
                elif btype in VISUAL_BLOCK_TYPES:
                    # Translate captions and footnotes attached to image / chart / table / code
                    for c_idx, cap in enumerate(blk.get("captions") or []):
                        c_text = (cap.get("content") or "").strip()
                        if not should_skip_text(c_text):
                            items.append(
                                TranslationItem(
                                    item_id=f"p{p_idx}_b{b_idx}_c{c_idx}",
                                    text=c_text,
                                    kind="caption",
                                    page_idx=p_idx,
                                    block_idx=b_idx,
                                    sub_idx=c_idx,
                                    hint=f"{btype}_caption",
                                )
                            )
                    for f_idx, fn in enumerate(blk.get("footnotes") or []):
                        f_text = (fn.get("content") or "").strip()
                        if not should_skip_text(f_text):
                            items.append(
                                TranslationItem(
                                    item_id=f"p{p_idx}_b{b_idx}_f{f_idx}",
                                    text=f_text,
                                    kind="footnote",
                                    page_idx=p_idx,
                                    block_idx=b_idx,
                                    sub_idx=f_idx,
                                    hint=f"{btype}_footnote",
                                )
                            )
                    # For HTML tables, translate cell-by-cell without breaking <table> structure
                    if btype == "table":
                        raw_html = (blk.get("content") or "").strip()
                        if "<table" in raw_html.lower():
                            soup = BeautifulSoup(raw_html, "lxml")
                            cells = soup.find_all(["td", "th"])
                            table_soups[(p_idx, b_idx)] = soup
                            for cell_idx, cell in enumerate(cells):
                                cell_text = cell.decode_contents().strip()
                                if not should_skip_text(cell_text):
                                    items.append(
                                        TranslationItem(
                                            item_id=f"p{p_idx}_b{b_idx}_t{cell_idx}",
                                            text=cell_text,
                                            kind="table_cell",
                                            page_idx=p_idx,
                                            block_idx=b_idx,
                                            sub_idx=cell_idx,
                                            hint="table_cell",
                                        )
                                    )
        return items, table_soups

    def _hit_glossary(self, text: str, glossary: dict[str, str]) -> dict[str, str]:
        if not glossary:
            return {}
        lower = text.lower()
        return {k: v for k, v in glossary.items() if k.lower() in lower}

    def _make_batches(self, items: list[TranslationItem]) -> list[list[TranslationItem]]:
        batches: list[list[TranslationItem]] = []
        cur: list[TranslationItem] = []
        cur_chars = 0
        for item in items:
            item_len = len(item.text)
            if cur and (
                cur_chars + item_len > self.config.max_batch_chars
                or len(cur) >= self.config.max_batch_items
            ):
                batches.append(cur)
                cur = []
                cur_chars = 0
            cur.append(item)
            cur_chars += item_len
        if cur:
            batches.append(cur)
        return batches

    async def _translate_batch(
        self,
        batch: list[TranslationItem],
        context_text: str,
        glossary: dict[str, str],
        sem: asyncio.Semaphore,
        stats: TranslationStats,
    ) -> dict[str, str]:
        protected_pairs: list[tuple[TranslationItem, str, dict[str, str]]] = []
        joined_source = "\n".join(it.text for it in batch)
        hit_terms = self._hit_glossary(joined_source, glossary)

        for it in batch:
            p_text, m_map = protect_inline_tokens(it.text)
            protected_pairs.append((it, p_text, m_map))

        user_sections: list[str] = []
        if context_text:
            user_sections.append(f"<context>\n{context_text[:900]}\n</context>")
        if hit_terms:
            g_lines = "\n".join(f"{k} => {v}" for k, v in hit_terms.items())
            user_sections.append(f"<glossary>\n{g_lines}\n</glossary>")

        xml_blocks = "\n".join(f'<b id="{it.item_id}">{p_txt}</b>' for it, p_txt, _ in protected_pairs)
        user_sections.append(xml_blocks)

        messages = [
            {
                "role": "system",
                "content": SYSTEM_PROMPT_TEMPLATE.format(target_lang=self.config.target_lang),
            },
            {"role": "user", "content": "\n\n".join(user_sections)},
        ]

        async with sem:
            self._check_cancelled()
            raw_out = await self._chat_with_retry(messages)

        parsed = {bid: txt.strip() for bid, txt in BLOCK_OUT_RE.findall(raw_out)}
        expected_ids = {it.item_id for it in batch}

        # Validation: exact ID set + 100% placeholder preservation + sanity non-empty
        results: dict[str, str] = {}
        valid = set(parsed.keys()) == expected_ids
        if valid:
            for it, _, m_map in protected_pairs:
                cand = parsed[it.item_id]
                if not cand:
                    valid = False
                    break
                # Guard against severe repetition runaway (> 4x source length for long paragraphs)
                if len(it.text) > 100 and len(cand) > len(it.text) * 4:
                    valid = False
                    break
                restored, math_ok = restore_inline_tokens(cand, m_map)
                if not math_ok or has_meta_leak(restored):
                    valid = False
                    break
                results[it.item_id] = restored

        if valid:
            stats.api_translated += len(batch)
            if self.cache:
                for it in batch:
                    item_hit = self._hit_glossary(it.text, glossary)
                    ck = self.cache.make_key(it.text, self.config.model, self.config.target_lang, item_hit)
                    self.cache.set(ck, self.config.model, self.config.target_lang, it.text, results[it.item_id])
            return results

        # Binary split retry when a batch fails validation
        if len(batch) > 1:
            mid = len(batch) // 2
            self.progress_cb(f"批次校验未通过（{len(batch)} 块），自动拆分重试...")
            left = await self._translate_batch(batch[:mid], context_text, glossary, sem, stats)
            right = await self._translate_batch(batch[mid:], context_text, glossary, sem, stats)
            return {**left, **right}

        # Single-item retry with direct plain prompt before giving up
        single, p_txt, m_map = protected_pairs[0]
        try:
            async with sem:
                retry_out = await self._chat_with_retry(
                    [
                        {
                            "role": "system",
                            "content": (
                                f"将用户输入直接翻译为{self.config.target_lang}。"
                                "务必原样保留所有 <m0/>、<m1/> 占位符，不要输出任何额外解释。"
                            ),
                        },
                        {"role": "user", "content": p_txt},
                    ],
                    temperature=0.1,
                    max_attempts=2,
                )
            # Strip accidental <b id="..."> wrapper if model added it
            m_tag = BLOCK_OUT_RE.search(retry_out)
            candidate = m_tag.group(2).strip() if m_tag else retry_out.strip()
            restored, math_ok = restore_inline_tokens(candidate, m_map)
            if candidate and math_ok and not has_meta_leak(restored):
                stats.api_translated += 1
                if self.cache:
                    item_hit = self._hit_glossary(single.text, glossary)
                    ck = self.cache.make_key(single.text, self.config.model, self.config.target_lang, item_hit)
                    self.cache.set(ck, self.config.model, self.config.target_lang, single.text, restored)
                return {single.item_id: restored}
        except Exception:
            pass

        stats.fallbacks += 1
        self.progress_cb(f"[回退原文] 块 {single.item_id} 占位符校验失败，保留原文。")
        return {single.item_id: single.text}

    async def translate_structured_async(
        self,
        structured: dict[str, Any],
        *,
        mock_fn: Callable[[str], str] | None = None,
    ) -> tuple[dict[str, Any], TranslationStats, dict[str, str]]:
        """Translate structured_content dict in-memory and return (translated_dict, stats, glossary)."""
        out = copy.deepcopy(structured)
        stats = TranslationStats()

        glossary: dict[str, str] = {}
        self._check_cancelled()
        if self.config.auto_glossary and mock_fn is None:
            self._emit_stage("glossary", 30, "正在自动抽取文档术语表...")
            glossary.update(await self.extract_auto_glossary(out))
        else:
            self._emit_stage("glossary", 32, "正在准备术语表...")
        # Custom glossary overrides auto-extracted terms
        glossary.update(self.custom_glossary)
        stats.glossary_terms = len(glossary)
        self._emit_stage("glossary", 35, f"术语表就绪（共 {len(glossary)} 条）")
        self._check_cancelled()

        items, table_soups = self._collect_items(out)
        stats.total_items = len(items)
        if not items:
            self._emit_stage("translating", 82, "文档中无待译文本片段，跳过翻译")
            return out, stats, glossary

        translated_map: dict[str, str] = {}
        pending: list[TranslationItem] = []

        self._emit_stage("translating", 36, f"开始翻译（共 {len(items)} 个文本片段）...")
        if mock_fn is not None:
            total_items = max(len(items), 1)
            for idx, it in enumerate(items, start=1):
                self._check_cancelled()
                p_txt, m_map = protect_inline_tokens(it.text)
                t_txt = mock_fn(p_txt)
                restored, _ = restore_inline_tokens(t_txt, m_map)
                translated_map[it.item_id] = restored
                stats.api_translated += 1
                if idx == total_items or idx % max(1, total_items // 5) == 0:
                    pct = 36 + int(round((idx / total_items) * 46))
                    self._emit_stage("translating", min(82, pct), f"模拟翻译进度 ({idx}/{len(items)})...")
        else:
            for it in items:
                if self.cache:
                    item_hit = self._hit_glossary(it.text, glossary)
                    ck = self.cache.make_key(it.text, self.config.model, self.config.target_lang, item_hit)
                    cached = self.cache.get(ck)
                    if cached is not None and not has_meta_leak(cached):
                        translated_map[it.item_id] = cached
                        stats.cache_hits += 1
                        continue
                pending.append(it)

            if pending:
                batches = self._make_batches(pending)
                self.progress_cb(
                    f"共 {len(items)} 个待译片段（缓存命中 {stats.cache_hits}，需调用 API {len(pending)} 个，分为 {len(batches)} 批，并发 {self.config.concurrency}）"
                )
                sem = asyncio.Semaphore(self.config.concurrency)
                tasks = []
                # Map item_id -> original index for sliding context lookup
                item_pos = {it.item_id: idx for idx, it in enumerate(items)}
                for idx, batch in enumerate(batches):
                    first_pos = item_pos[batch[0].item_id]
                    ctx_items = items[max(0, first_pos - 2) : first_pos]
                    ctx_text = "\n".join(c.text for c in ctx_items)
                    tasks.append(
                        asyncio.create_task(
                            self._translate_batch(batch, ctx_text, glossary, sem, stats)
                        )
                    )

                completed = 0
                try:
                    for fut in asyncio.as_completed(tasks):
                        self._check_cancelled()
                        res = await fut
                        translated_map.update(res)
                        completed += 1
                        pct = 36 + int(round((completed / max(len(batches), 1)) * 46))
                        self.progress_cb(f"翻译进度: {completed}/{len(batches)} 批完成")
                        self._emit_stage(
                            "translating",
                            min(82, pct),
                            f"正在翻译 ({completed}/{len(batches)} 批)...",
                        )
                except PipelineCancelledError:
                    for t in tasks:
                        if not t.done():
                            t.cancel()
                    await asyncio.gather(*tasks, return_exceptions=True)
                    raise
            else:
                self.progress_cb(f"全部 {stats.cache_hits} 个片段均命中本地缓存，跳过 API 调用。")
                self._emit_stage("translating", 82, f"全部 {stats.cache_hits} 个片段命中本地缓存")

        # Write translations back into structured_content
        for it in items:
            tr = translated_map.get(it.item_id, it.text)
            blk = out["pages"][it.page_idx]["blocks"][it.block_idx]
            if it.kind == "block":
                blk["translated"] = tr
            elif it.kind == "caption":
                blk["captions"][it.sub_idx]["translated"] = tr
            elif it.kind == "footnote":
                blk["footnotes"][it.sub_idx]["translated"] = tr
            elif it.kind == "table_cell":
                soup = table_soups[(it.page_idx, it.block_idx)]
                cells = soup.find_all(["td", "th"])
                cell = cells[it.sub_idx]
                cell.clear()
                frag = BeautifulSoup(tr, "html.parser")
                for node in list(frag.contents):
                    cell.append(node)

        for (p_idx, b_idx), soup in table_soups.items():
            table_tag = soup.find("table")
            if table_tag is not None:
                out["pages"][p_idx]["blocks"][b_idx]["translated"] = str(table_tag)

        return out, stats, glossary

    def translate_structured(
        self,
        structured: dict[str, Any],
        *,
        mock_fn: Callable[[str], str] | None = None,
    ) -> tuple[dict[str, Any], TranslationStats, dict[str, str]]:
        return asyncio.run(self.translate_structured_async(structured, mock_fn=mock_fn))
