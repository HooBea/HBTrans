"""Typst-based Reflow PDF renderer (bilingual & translation-only) + Markdown exporter."""

from __future__ import annotations

import copy
import html as html_lib
import os
import re
import shutil
import tempfile
from pathlib import Path
from typing import Any

import typst
from bs4 import BeautifulSoup

from .math_utils import (
    HTML_INLINE_RE,
    MATH_TOKEN_RE,
    extract_equation_tag,
    strip_math_delimiters,
    write_math_svg,
)

# Matches inline math, lightweight HTML tags (sup/sub/u/i/em/b/strong), Markdown links, or **bold**
INLINE_PART_RE = re.compile(
    r"(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|(?<!\\)\$(?!\$)(?:\\.|[^$\n])+?(?<!\\)\$|\\\([\s\S]+?\\\)"
    r"|<sup>[\s\S]*?</sup>|<sub>[\s\S]*?</sub>|<u>[\s\S]*?</u>|<i>[\s\S]*?</i>|<em>[\s\S]*?</em>|<b>[\s\S]*?</b>|<strong>[\s\S]*?</strong>"
    r"|\[[^\]]+\]\((?:mailto:|https?://)[^)]+\)"
    r"|\*\*[^*\n]+?\*\*)",
    re.IGNORECASE,
)
MD_LINK_PARSE_RE = re.compile(r"^\[([^\]]+)\]\(((?:mailto:|https?://)[^)]+)\)$", re.IGNORECASE)

SKIP_REFLOW_TYPES = {"header", "footer", "page_number", "aside_text"}


def _escape_typst_text(s: str) -> str:
    """Escape plain text for Typst markup mode."""
    # Unescape common Markdown backslash-escaped punctuation (e.g. \*\*p<0.01)
    s = re.sub(r"\\([*_`#\[\]<>])", r"\1", s)
    # Escape Typst special characters
    replacements = [
        ("\\", "\\\\"),
        ("#", "\\#"),
        ("$", "\\$"),
        ("@", "\\@"),
        ("<", "\\<"),
        (">", "\\>"),
        ("*", "\\*"),
        ("_", "\\_"),
        ("`", "\\`"),
        ("[", "\\["),
        ("]", "\\]"),
        ("~", "\\~"),
    ]
    for old, new in replacements:
        s = s.replace(old, new)
    return s


def _inline_to_typst(text: str, asset_dir: Path, *, base_size_pt: float = 10.5) -> str:
    """Convert a paragraph/span containing LaTeX math, sup/sub, and bold into Typst markup."""
    if not text:
        return ""
    out: list[str] = []
    pos = 0
    for m in INLINE_PART_RE.finditer(text):
        if m.start() > pos:
            out.append(_escape_typst_text(text[pos : m.start()]))
        tok = m.group(0)
        low = tok.lower()
        if low.startswith("<sup>") and low.endswith("</sup>"):
            inner = _inline_to_typst(tok[5:-6], asset_dir, base_size_pt=base_size_pt * 0.75)
            out.append(f"#super[{inner}]")
        elif low.startswith("<sub>") and low.endswith("</sub>"):
            inner = _inline_to_typst(tok[5:-6], asset_dir, base_size_pt=base_size_pt * 0.75)
            out.append(f"#sub[{inner}]")
        elif low.startswith("<u>") and low.endswith("</u>"):
            inner = _inline_to_typst(tok[3:-4], asset_dir, base_size_pt=base_size_pt)
            out.append(f"#underline[{inner}]")
        elif (low.startswith("<i>") and low.endswith("</i>")) or (low.startswith("<em>") and low.endswith("</em>")):
            cut = 3 if low.startswith("<i>") else 4
            inner = _inline_to_typst(tok[cut : -(cut + 1)], asset_dir, base_size_pt=base_size_pt)
            out.append(f"#emph[{inner}]")
        elif (low.startswith("<b>") and low.endswith("</b>")) or (low.startswith("<strong>") and low.endswith("</strong>")):
            cut = 3 if low.startswith("<b>") else 8
            inner = _inline_to_typst(tok[cut : -(cut + 1)], asset_dir, base_size_pt=base_size_pt)
            out.append(f"#strong[{inner}]")
        elif tok.startswith("**") and tok.endswith("**") and len(tok) > 4:
            inner = _inline_to_typst(tok[2:-2], asset_dir, base_size_pt=base_size_pt)
            out.append(f"#strong[{inner}]")
        elif tok.startswith("[") and tok.endswith(")") and MD_LINK_PARSE_RE.match(tok):
            lm = MD_LINK_PARSE_RE.match(tok)
            label_typ = _inline_to_typst(lm.group(1), asset_dir, base_size_pt=base_size_pt)
            url_str = lm.group(2).replace('"', "%22")
            out.append(f'#link("{url_str}")[{label_typ}]')
        else:
            # LaTeX math token
            latex, is_disp = strip_math_delimiters(tok)
            rendered = write_math_svg(latex, asset_dir, display=is_disp, size=12.0)
            if rendered is not None:
                fname, meta = rendered
                height_em = min(max(meta.height / 12.0 * 0.92, 0.85), 2.8)
                baseline_pct = round(meta.baseline_ratio * 100.0, 1)
                out.append(
                    f'#box(baseline: {baseline_pct}%, image("{fname}", height: {height_em:.2f}em))'
                )
            else:
                out.append(f"#raw({repr(latex)})")
        pos = m.end()
    if pos < len(text):
        out.append(_escape_typst_text(text[pos:]))
    return "".join(out)


def _html_table_to_typst(table_html: str, asset_dir: Path) -> str:
    """Convert an HTML <table> into a styled Typst #table(...)."""
    soup = BeautifulSoup(table_html, "lxml")
    table = soup.find("table")
    if table is None:
        return _inline_to_typst(table_html, asset_dir, base_size_pt=9.0)

    rows = table.find_all("tr")
    if not rows:
        return ""

    # Determine column count accounting for colspan
    max_cols = 1
    for tr in rows:
        col_sum = 0
        for cell in tr.find_all(["th", "td"], recursive=False):
            col_sum += max(1, int(cell.get("colspan") or 1))
        max_cols = max(max_cols, col_sum)

    cells_typ: list[str] = []
    for r_idx, tr in enumerate(rows):
        for cell in tr.find_all(["th", "td"], recursive=False):
            colspan = max(1, int(cell.get("colspan") or 1))
            rowspan = max(1, int(cell.get("rowspan") or 1))
            inner_html = cell.decode_contents().strip()
            # Preserve <sup>/<sub> while decoding basic HTML entities
            inner_clean = html_lib.unescape(inner_html)
            body = _inline_to_typst(inner_clean, asset_dir, base_size_pt=9.0)
            is_header = cell.name == "th" or r_idx == 0
            if is_header and body:
                body = f"#strong[{body}]"
            args = []
            if colspan > 1:
                args.append(f"colspan: {colspan}")
            if rowspan > 1:
                args.append(f"rowspan: {rowspan}")
            if is_header:
                args.append('fill: rgb("#f3f5f8")')
            if args:
                cells_typ.append(f"  table.cell({', '.join(args)})[{body}],")
            else:
                cells_typ.append(f"  [{body}],")

    cols_spec = ", ".join(["auto"] * max_cols)
    return (
        "#block(breakable: true, width: 100%)[\n"
        "  #set text(size: 8.8pt)\n"
        f"  #table(\n    columns: ({cols_spec}),\n"
        '    stroke: 0.45pt + rgb("#cbd5e1"),\n'
        "    inset: (x: 6pt, y: 5pt),\n"
        + "\n".join(cells_typ)
        + "\n  )\n]\n"
    )


def _merge_reflow_blocks(structured: dict[str, Any]) -> list[dict[str, Any]]:
    """Flatten pages into a continuous reading stream and merge `continues_prev` paragraphs."""
    merged: list[dict[str, Any]] = []
    for page in structured.get("pages", []):
        for raw_blk in page.get("blocks", []):
            blk = copy.deepcopy(raw_blk)
            btype = blk.get("type", "")
            if btype in SKIP_REFLOW_TYPES:
                continue
            if (
                btype == "text"
                and blk.get("continues_prev")
                and merged
                and merged[-1].get("type") == "text"
            ):
                prev = merged[-1]
                prev_src = (prev.get("content") or "").rstrip()
                cur_src = (blk.get("content") or "").lstrip()
                joiner = "" if prev_src.endswith("-") else " "
                if prev_src.endswith("-") and cur_src and cur_src[0].islower():
                    prev["content"] = prev_src[:-1] + cur_src
                else:
                    prev["content"] = f"{prev_src}{joiner}{cur_src}".strip()

                prev_tr = (prev.get("translated") or prev_src).rstrip()
                cur_tr = (blk.get("translated") or cur_src).lstrip()
                prev["translated"] = f"{prev_tr}{cur_tr}".strip()
                continue
            merged.append(blk)
    return merged


def _copy_image_asset(image_source: str, extracted_dir: Path, asset_dir: Path) -> str | None:
    if not image_source:
        return None
    src = extracted_dir / image_source
    if not src.exists():
        # Try relative filename fallback
        alt = extracted_dir / "images" / Path(image_source).name
        if alt.exists():
            src = alt
        else:
            return None
    dst_name = f"fig_{src.name}"
    dst = asset_dir / dst_name
    if not dst.exists():
        shutil.copy2(src, dst)
    return dst_name


def _build_typst_document(
    blocks: list[dict[str, Any]],
    *,
    extracted_dir: Path,
    asset_dir: Path,
    bilingual: bool,
    doc_title: str = "",
) -> str:
    preamble = r'''#set page(
  paper: "a4",
  margin: (x: 2.1cm, y: 2.1cm),
  numbering: "1 / 1",
  number-align: center,
  footer: context [
    #set text(size: 8.5pt, fill: rgb("#64748b"))
    #align(center)[#counter(page).display("1 / 1", both: true)]
  ],
)
#set text(
  font: ("Times New Roman", "STSong", "Noto Serif SC", "Noto Serif CJK SC", "Source Han Serif SC", "FandolSong", "AR PL UMing CN", "WenQuanYi Zen Hei", "Liberation Serif"),
  size: 10.5pt,
  fill: rgb("#1e293b"),
  lang: "zh",
)
#set par(
  justify: true,
  leading: 0.78em,
  spacing: 0.9em,
)
#show heading: it => {
  set text(font: ("Times New Roman", "Source Han Sans CN", "Microsoft YaHei", "Noto Sans SC", "Noto Sans CJK SC", "Source Han Sans SC", "FandolHei", "WenQuanYi Zen Hei", "Liberation Sans"), weight: "bold", fill: rgb("#0f172a"))
  v(0.55em, weak: true)
  it
  v(0.35em, weak: true)
}
#let srcbox(body) = block(
  width: 100%,
  fill: rgb("#f8fafc"),
  stroke: (left: 2.2pt + rgb("#94a3b8")),
  inset: (left: 9pt, right: 8pt, top: 5.5pt, bottom: 5.5pt),
  radius: (right: 3pt),
)[
  #set text(size: 9.2pt, fill: rgb("#475569"))
  #set par(leading: 0.62em, spacing: 0.45em)
  #body
]
'''
    lines: list[str] = [preamble]

    if doc_title:
        lines.append(
            f"#align(center)[#text(size: 13pt, weight: \"bold\", fill: rgb(\"#334155\"))[{_escape_typst_text(doc_title)}]]\n#v(0.6em)\n"
        )

    for blk in blocks:
        btype = blk.get("type", "")
        src = (blk.get("content") or "").strip()
        tr = (blk.get("translated") or src).strip()

        if btype in {"doc_title", "paragraph_title"}:
            level = 1 if btype == "doc_title" else max(1, min(4, int(blk.get("level") or 2)))
            eqs = "=" * level
            lines.append(f"#v(0.35em)\n{eqs} {_inline_to_typst(tr, asset_dir, base_size_pt=13.0)}")
            if bilingual and src and src != tr:
                lines.append(
                    f'#v(-0.1em)\n#text(size: 8.8pt, fill: rgb("#64748b"))[{_inline_to_typst(src, asset_dir, base_size_pt=8.8)}]\n#v(0.25em)'
                )

        elif btype == "equation":
            latex, _ = strip_math_delimiters(src)
            clean_latex, eq_tag = extract_equation_tag(latex)
            rendered = write_math_svg(clean_latex, asset_dir, display=True, size=14.0)
            if rendered is not None:
                fname, meta = rendered
                # Compute target height in pt (base ~10.5pt body -> 14pt math SVG scale ~0.82)
                target_h_pt = min(max(meta.height * 0.85, 13.0), 66.0)
                est_w_pt = meta.width * (target_h_pt / max(meta.height, 1.0))
                max_w_pt = 405.0 if eq_tag else 450.0
                if est_w_pt > max_w_pt:
                    img_expr = f'image("{fname}", width: {max_w_pt:.0f}pt)'
                else:
                    img_expr = f'image("{fname}", height: {target_h_pt:.1f}pt)'
                if eq_tag:
                    lines.append(
                        f'#block(width: 100%, above: 0.6em, below: 0.6em)['
                        f'#grid(columns: (1fr, auto), align: (center + horizon, right + horizon), gutter: 8pt, '
                        f'{img_expr}, [#text(size: 9.5pt, fill: rgb("#334155"))[({_escape_typst_text(eq_tag)})]])]'
                    )
                else:
                    lines.append(f'#align(center)[#{img_expr}]')
            else:
                lines.append(f"#align(center)[#raw({repr(clean_latex)})]")

        elif btype in {"image", "chart"}:
            img_file = _copy_image_asset(blk.get("image_source") or "", extracted_dir, asset_dir)
            cap_parts: list[str] = []
            for cap in blk.get("captions") or []:
                c_src = (cap.get("content") or "").strip()
                c_tr = (cap.get("translated") or c_src).strip()
                if not c_tr:
                    continue
                if bilingual and c_src and c_src != c_tr:
                    cap_parts.append(
                        f'{_inline_to_typst(c_tr, asset_dir, base_size_pt=9.0)} '
                        f'#linebreak() #text(size: 8.4pt, fill: rgb("#64748b"))[{_inline_to_typst(c_src, asset_dir, base_size_pt=8.4)}]'
                    )
                else:
                    cap_parts.append(_inline_to_typst(c_tr, asset_dir, base_size_pt=9.0))
            if img_file:
                lines.append('#align(center)[')
                lines.append(f'  #image("{img_file}", width: 82%)')
                if cap_parts:
                    lines.append('  #v(0.25em)')
                    lines.append(
                        f'  #block(width: 92%)[#set text(size: 9.2pt, fill: rgb("#334155")); {" #linebreak() ".join(cap_parts)}]'
                    )
                lines.append(']')
            elif cap_parts:
                lines.append(f'#text(size: 9.2pt)[{" ".join(cap_parts)}]')

        elif btype == "table":
            for cap in blk.get("captions") or []:
                c_src = (cap.get("content") or "").strip()
                c_tr = (cap.get("translated") or c_src).strip()
                if c_tr:
                    lines.append(f'#strong[{_inline_to_typst(c_tr, asset_dir, base_size_pt=9.5)}]')
                    if bilingual and c_src and c_src != c_tr:
                        lines.append(
                            f'#text(size: 8.6pt, fill: rgb("#64748b"))[{_inline_to_typst(c_src, asset_dir, base_size_pt=8.6)}]'
                        )
            table_html = tr if "<table" in tr.lower() else src
            if "<table" in table_html.lower():
                lines.append(_html_table_to_typst(table_html, asset_dir))
            else:
                img_file = _copy_image_asset(blk.get("image_source") or "", extracted_dir, asset_dir)
                if img_file:
                    lines.append(f'#align(center)[#image("{img_file}", width: 92%)]')

        elif btype == "code":
            code_txt = src.strip()
            if code_txt:
                lines.append(
                    f'#block(width: 100%, fill: rgb("#f1f5f9"), inset: 8pt, radius: 4pt)[#set text(size: 8.5pt); #raw({repr(code_txt)}, block: true)]'
                )

        else:
            # text / list / aside_text / page_footnote / ref_text / index
            if not src and not tr:
                continue
            if bilingual and src and src != tr:
                lines.append(f"#srcbox[{_inline_to_typst(src, asset_dir, base_size_pt=9.2)}]")
                lines.append(_inline_to_typst(tr, asset_dir, base_size_pt=10.5))
            else:
                lines.append(_inline_to_typst(tr, asset_dir, base_size_pt=10.5))
        lines.append("")

    return "\n".join(lines)


def _resolve_typst_font_paths() -> list[str]:
    """Return additional font directories for Typst (HBTRANS_FONT_DIR and Linux system font dirs)."""
    paths: list[str] = []
    env_dirs = os.getenv("HBTRANS_FONT_DIR", "").strip()
    if env_dirs:
        for raw in env_dirs.split(os.pathsep):
            raw = raw.strip()
            if raw:
                p = Path(raw).expanduser()
                if p.exists():
                    paths.append(str(p))
    if os.name != "nt":
        for sys_dir in (
            Path("/usr/share/fonts"),
            Path("/usr/local/share/fonts"),
            Path.home() / ".local/share/fonts",
        ):
            if sys_dir.exists() and str(sys_dir) not in paths:
                paths.append(str(sys_dir))
    return paths


def render_reflow_pdf(
    translated_structured: dict[str, Any],
    extracted_dir: Path,
    output_pdf: Path,
    *,
    bilingual: bool = True,
) -> Path:
    """Compile a publication-grade Reflow PDF using Typst + ziamath vector SVG formulas."""
    output_pdf = Path(output_pdf).resolve()
    output_pdf.parent.mkdir(parents=True, exist_ok=True)
    blocks = _merge_reflow_blocks(translated_structured)
    doc_title = (translated_structured.get("metadata") or {}).get("document", {}).get("title") or ""
    font_paths = _resolve_typst_font_paths()

    with tempfile.TemporaryDirectory(prefix="typst_reflow_") as td:
        asset_dir = Path(td)
        typ_source = _build_typst_document(
            blocks,
            extracted_dir=extracted_dir,
            asset_dir=asset_dir,
            bilingual=bilingual,
            doc_title=doc_title,
        )
        typ_file = asset_dir / "main.typ"
        typ_file.write_text(typ_source, encoding="utf-8")
        if font_paths:
            pdf_bytes = typst.compile(str(typ_file), font_paths=font_paths)
        else:
            pdf_bytes = typst.compile(str(typ_file))
        output_pdf.write_bytes(pdf_bytes)
    return output_pdf


def export_markdown(
    translated_structured: dict[str, Any],
    output_md: Path,
    *,
    bilingual: bool = False,
) -> Path:
    """Export clean Markdown (translated-only or stacked bilingual)."""
    output_md = Path(output_md).resolve()
    output_md.parent.mkdir(parents=True, exist_ok=True)
    blocks = _merge_reflow_blocks(translated_structured)
    parts: list[str] = []

    for blk in blocks:
        btype = blk.get("type", "")
        src = (blk.get("content") or "").strip()
        tr = (blk.get("translated") or src).strip()

        if btype in {"doc_title", "paragraph_title"}:
            level = 1 if btype == "doc_title" else max(1, min(6, int(blk.get("level") or 2)))
            hashes = "#" * level
            parts.append(f"{hashes} {tr}")
            if bilingual and src and src != tr:
                parts.append(f"> {src}")
        elif btype == "equation":
            latex, _ = strip_math_delimiters(src)
            parts.append(f"$$\n{latex}\n$$")
        elif btype in {"image", "chart"}:
            img_src = blk.get("image_source") or ""
            if img_src:
                parts.append(f"![]({img_src})")
            for cap in blk.get("captions") or []:
                c_src = (cap.get("content") or "").strip()
                c_tr = (cap.get("translated") or c_src).strip()
                if c_tr:
                    parts.append(f"*{c_tr}*")
                if bilingual and c_src and c_src != c_tr:
                    parts.append(f"> {c_src}")
        elif btype == "table":
            for cap in blk.get("captions") or []:
                c_src = (cap.get("content") or "").strip()
                c_tr = (cap.get("translated") or c_src).strip()
                if c_tr:
                    parts.append(f"**{c_tr}**")
            parts.append(tr or src)
        else:
            if not tr and not src:
                continue
            if bilingual and src and src != tr:
                parts.append(f"> {src}\n\n{tr}")
            else:
                parts.append(tr)

    output_md.write_text("\n\n".join(parts) + "\n", encoding="utf-8")
    return output_md
