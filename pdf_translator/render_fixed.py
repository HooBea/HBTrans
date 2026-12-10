"""PyMuPDF-based Fixed-Layout PDF renderer + Side-by-Side / Interleaved Bilingual Merger.

Upgraded typography engine:
- Genuine TrueType Songti (STSONG.TTF) for academic body/captions and DengXian Bold (Dengb.ttf) for headings.
- Extracts original font size, dominant color, line spacing, centering, and first-line indentation directly
  from the source PDF text layer before redaction.
- Automatically preserves dark journal banners / badges and ensures dark-background contrast.
- Subsets embedded CJK fonts (`doc.subset_fonts()`) to keep output PDFs compact (~200-300 KB/page).
"""

from __future__ import annotations

import html as html_lib
import os
import re
import statistics
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pymupdf

from .math_utils import strip_math_delimiters, write_math_png

INLINE_HTML_TOKEN_RE = re.compile(
    r"(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|(?<!\\)\$(?!\$)(?:\\.|[^$\n])+?(?<!\\)\$|\\\([\s\S]+?\\\)"
    r"|<sup>[\s\S]*?</sup>|<sub>[\s\S]*?</sub>|<u>[\s\S]*?</u>|<i>[\s\S]*?</i>|<em>[\s\S]*?</em>|<b>[\s\S]*?</b>|<strong>[\s\S]*?</strong>"
    r"|\[[^\]]+\]\((?:mailto:|https?://)[^)]+\)"
    r"|\*\*[^*\n]+?\*\*)",
    re.IGNORECASE,
)
MD_LINK_PARSE_RE = re.compile(r"^\[([^\]]+)\]\(((?:mailto:|https?://)[^)]+)\)$", re.IGNORECASE)

WINDOWS_FONTS_DIR = Path(r"C:\Windows\Fonts")
SKIP_FIXED_TYPES = {"header", "footer", "page_number", "aside_text", "equation", "code"}

# Preferred font filename lists (case-insensitive) for cross-platform discovery.
# Windows STSONG.TTF + Dengb.ttf remain first for zero visual regression on Windows.
BODY_FONT_CANDIDATES = (
    "STSONG.TTF",
    "simsun.ttc",
    "simsun.ttf",
    "NotoSerifSC-Regular.ttf",
    "NotoSerifCJKsc-Regular.ttf",
    "NotoSerifCJK-Regular.ttf",
    "uming.ttc",
    "uming.ttf",
    "FandolSong-Regular.ttf",
    "SourceHanSerifSC-Regular.ttf",
    "SourceHanSerifCN-Regular.ttf",
    "wqy-zenhei.ttc",
    "wqy-microhei.ttc",
    "NotoSerifCJK-Regular.ttc",
    "NotoSerifSC-Regular.otf",
    "NotoSerifCJK-Regular.otf",
    "FandolSong-Regular.otf",
    "NotoSansSC-Regular.ttf",
    "NotoSansCJK-Regular.ttc",
)

BOLD_FONT_CANDIDATES = (
    "Dengb.ttf",
    "msyhbd.ttc",
    "simhei.ttf",
    "NotoSansSC-Bold.ttf",
    "NotoSansCJKsc-Bold.ttf",
    "NotoSansCJK-Bold.ttf",
    "SourceHanSansSC-Bold.ttf",
    "SourceHanSansCN-Bold.ttf",
    "FandolHei-Regular.ttf",
    "wqy-zenhei.ttc",
    "wqy-microhei.ttc",
    "NotoSansCJK-Bold.ttc",
    "NotoSansSC-Bold.otf",
    "NotoSansCJK-Bold.otf",
    "FandolHei-Regular.otf",
)

FIXED_CSS_BODY = """
html, body {
  margin: 0;
  padding: 0;
  color: #111111;
}
p {
  margin: 0;
  padding: 0;
  word-break: break-word;
}
.title {
  font-family: 'DengBold';
}
.body {
  font-family: 'SongBody';
}
.caption {
  font-family: 'SongBody';
  color: #1f2937;
}
b, strong {
  font-family: 'DengBold';
  font-weight: normal;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-family: 'SongBody';
  font-size: 8.5pt;
  line-height: 1.25;
}
th, td {
  border: 0.5pt solid #94a3b8;
  padding: 2pt 3.5pt;
  text-align: left;
  vertical-align: middle;
}
th {
  font-family: 'DengBold';
  background-color: #f1f5f9;
}
img.math {
  display: inline;
  border: 0;
}
sup, sub {
  font-size: 72%;
  line-height: 0;
}
"""


def _build_fixed_css(body_font_file: str = "STSONG.TTF", bold_font_file: str = "Dengb.ttf") -> str:
    return (
        "\n@font-face {\n"
        "  font-family: 'SongBody';\n"
        f"  src: url('{body_font_file}');\n"
        "}\n"
        "@font-face {\n"
        "  font-family: 'DengBold';\n"
        f"  src: url('{bold_font_file}');\n"
        "}\n"
        + FIXED_CSS_BODY.lstrip("\n")
    )


# IMPORTANT: MuPDF Story resolves the FIRST @font-face cleanly for CJK+Latin when using TrueType (.ttf).
# Do NOT put a Latin-only font first or use CFF .otf fonts here.
FIXED_CSS = _build_fixed_css("STSONG.TTF", "Dengb.ttf")


def _candidate_font_roots() -> list[Path]:
    roots: list[Path] = []
    env_dirs = os.getenv("HBTRANS_FONT_DIR", "").strip()
    if env_dirs:
        for raw in env_dirs.split(os.pathsep):
            raw = raw.strip()
            if raw:
                p = Path(raw).expanduser()
                if p.exists():
                    roots.append(p)
    if WINDOWS_FONTS_DIR.exists():
        roots.append(WINDOWS_FONTS_DIR)
    for sys_dir in (
        Path("/usr/share/fonts"),
        Path("/usr/local/share/fonts"),
        Path.home() / ".local/share/fonts",
        Path.home() / ".fonts",
        Path("/System/Library/Fonts"),
        Path("/Library/Fonts"),
    ):
        if sys_dir.exists():
            roots.append(sys_dir)
    # Deduplicate while preserving priority order
    seen: set[str] = set()
    unique: list[Path] = []
    for r in roots:
        key = str(r.resolve())
        if key not in seen:
            seen.add(key)
            unique.append(r)
    return unique


def _resolve_fixed_fonts() -> tuple[list[Path], str]:
    """Resolve (archive_font_dirs, css) across Windows and Linux/macOS servers.

    On Windows without HBTRANS_FONT_DIR override, directly uses C:\\Windows\\Fonts\\STSONG.TTF
    and Dengb.ttf for exact zero-regression typography.
    """
    env_dirs = os.getenv("HBTRANS_FONT_DIR", "").strip()
    if not env_dirs and WINDOWS_FONTS_DIR.exists():
        stsong = WINDOWS_FONTS_DIR / "STSONG.TTF"
        dengb = WINDOWS_FONTS_DIR / "Dengb.ttf"
        if stsong.exists() and dengb.exists():
            return [WINDOWS_FONTS_DIR], FIXED_CSS

    roots = _candidate_font_roots()
    if not roots:
        return [], FIXED_CSS

    # Collect font files lazily with lowercase name index
    by_lower: dict[str, Path] = {}
    all_fonts: list[Path] = []
    valid_exts = {".ttf", ".ttc", ".otf"}
    for root in roots:
        if root.is_file() and root.suffix.lower() in valid_exts:
            key = root.name.lower()
            by_lower.setdefault(key, root)
            all_fonts.append(root)
            continue
        for dirpath, _, filenames in os.walk(root):
            dp = Path(dirpath)
            for fn in filenames:
                low = fn.lower()
                if any(low.endswith(ext) for ext in valid_exts):
                    fp = dp / fn
                    by_lower.setdefault(low, fp)
                    all_fonts.append(fp)

    def _pick(candidates: tuple[str, ...], keywords: tuple[str, ...]) -> Path | None:
        for name in candidates:
            hit = by_lower.get(name.lower())
            if hit is not None:
                return hit
        # Prefer .ttf/.ttc before .otf when falling back by keyword
        for ext_group in ((".ttf", ".ttc"), (".otf",)):
            for kw in keywords:
                for fp in all_fonts:
                    low = fp.name.lower()
                    if any(low.endswith(ext) for ext in ext_group) and kw in low:
                        return fp
        return None

    body_path = _pick(
        BODY_FONT_CANDIDATES,
        ("song", "uming", "serifcjk", "serifsc", "zenhei", "microhei", "cjk", "hans"),
    )
    bold_path = _pick(
        BOLD_FONT_CANDIDATES,
        ("dengb", "sanscjk", "sanssc", "fandolhei", "zenhei", "microhei", "hei", "cjk", "hans"),
    )
    if body_path is None and bold_path is not None:
        body_path = bold_path
    if bold_path is None and body_path is not None:
        bold_path = body_path

    if body_path is None or bold_path is None:
        fallback_dirs = [r if r.is_dir() else r.parent for r in roots[:2]]
        return fallback_dirs, FIXED_CSS

    font_dirs: list[Path] = []
    for p in (body_path.parent, bold_path.parent):
        if p not in font_dirs:
            font_dirs.append(p)
    css = _build_fixed_css(body_path.name, bold_path.name)
    return font_dirs, css


@dataclass
class OrigBlockStyle:
    font_size: float | None = None
    line_height_ratio: float | None = None
    text_color_hex: str = "#111111"
    centered: bool = False
    indented: bool = False
    bold_dominant: bool = False


def _luminance(rgb: tuple[float, float, float]) -> float:
    return 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]


def _int_color_to_rgb(c: int) -> tuple[float, float, float]:
    r = ((c >> 16) & 255) / 255.0
    g = ((c >> 8) & 255) / 255.0
    b = (c & 255) / 255.0
    return (r, g, b)


def _rgb_to_hex(rgb: tuple[float, float, float]) -> str:
    return "#{:02x}{:02x}{:02x}".format(
        int(max(0, min(255, round(rgb[0] * 255)))),
        int(max(0, min(255, round(rgb[1] * 255)))),
        int(max(0, min(255, round(rgb[2] * 255)))),
    )


def _sample_background_rgb(
    pixmap: pymupdf.Pixmap, page_rect: pymupdf.Rect, box: pymupdf.Rect
) -> tuple[float, float, float]:
    """Sample perimeter & corner pixels of a bounding box to determine local background color."""
    try:
        sx = pixmap.width / max(page_rect.width, 1.0)
        sy = pixmap.height / max(page_rect.height, 1.0)
        x0 = max(0, min(pixmap.width - 1, int(box.x0 * sx)))
        y0 = max(0, min(pixmap.height - 1, int(box.y0 * sy)))
        x1 = max(0, min(pixmap.width - 1, int(box.x1 * sx)))
        y1 = max(0, min(pixmap.height - 1, int(box.y1 * sy)))

        samples: list[tuple[int, int, int]] = []
        step_x = max(1, (x1 - x0) // 12)
        step_y = max(1, (y1 - y0) // 12)
        for x in range(x0, x1 + 1, step_x):
            for y in (max(0, y0 - 1), min(pixmap.height - 1, y1 + 1)):
                px = pixmap.pixel(x, y)
                samples.append((px[0], px[1], px[2]))
        for y in range(y0, y1 + 1, step_y):
            for x in (max(0, x0 - 1), min(pixmap.width - 1, x1 + 1)):
                px = pixmap.pixel(x, y)
                samples.append((px[0], px[1], px[2]))

        if not samples:
            return (1.0, 1.0, 1.0)

        # Quantize slightly to find the dominant background color mode (handles dark banners accurately!)
        buckets: dict[tuple[int, int, int], list[tuple[int, int, int]]] = {}
        for r, g, b in samples:
            key = (r // 16, g // 16, b // 16)
            buckets.setdefault(key, []).append((r, g, b))
        dominant = max(buckets.values(), key=len)
        r = sum(c[0] for c in dominant) / len(dominant)
        g = sum(c[1] for c in dominant) / len(dominant)
        b = sum(c[2] for c in dominant) / len(dominant)
        if r >= 245 and g >= 245 and b >= 245:
            return (1.0, 1.0, 1.0)
        return (r / 255.0, g / 255.0, b / 255.0)
    except Exception:
        return (1.0, 1.0, 1.0)


def _extract_orig_block_style(
    page: pymupdf.Page, rect: pymupdf.Rect, page_rect: pymupdf.Rect, kind: str
) -> OrigBlockStyle:
    """Inspect original PDF text spans inside `rect` to match font size, color, spacing, alignment, and indent."""
    style = OrigBlockStyle()
    try:
        d = page.get_text("dict", clip=rect)
    except Exception:
        return style

    sizes: list[float] = []
    colors: dict[int, int] = {}
    bold_chars = 0
    total_chars = 0
    line_boxes: list[tuple[float, float, float, float]] = []

    for blk in d.get("blocks", []):
        if blk.get("type") != 0:
            continue
        for ln in blk.get("lines", []):
            lb = ln.get("bbox")
            ln_txt = "".join(sp.get("text", "") for sp in ln.get("spans", [])).strip()
            if lb and ln_txt:
                line_boxes.append((lb[0], lb[1], lb[2], lb[3]))
            for sp in ln.get("spans", []):
                txt = (sp.get("text") or "").strip()
                if not txt:
                    continue
                n = len(txt)
                total_chars += n
                sz = float(sp.get("size") or 0.0)
                if 4.5 <= sz <= 36.0:
                    sizes.extend([sz] * min(n, 20))
                col = int(sp.get("color", 0))
                colors[col] = colors.get(col, 0) + n
                flags = int(sp.get("flags", 0))
                fname = (sp.get("font") or "").lower()
                if (flags & 16) or "bold" in fname or "medi" in fname or "demi" in fname:
                    bold_chars += n

    if sizes:
        style.font_size = float(statistics.median(sizes))
    if colors:
        dom_col = max(colors.items(), key=lambda kv: kv[1])[0]
        style.text_color_hex = _rgb_to_hex(_int_color_to_rgb(dom_col))
    if total_chars > 0:
        style.bold_dominant = (bold_chars / total_chars) >= 0.55

    if len(line_boxes) >= 2:
        line_boxes.sort(key=lambda b: b[1])
        # Estimate vertical line pitch
        y_steps = [
            line_boxes[i + 1][1] - line_boxes[i][1]
            for i in range(len(line_boxes) - 1)
            if (line_boxes[i + 1][1] - line_boxes[i][1]) > 4.0
        ]
        if y_steps and style.font_size and style.font_size > 0:
            med_step = float(statistics.median(y_steps))
            ratio = med_step / style.font_size
            if 1.05 <= ratio <= 2.4:
                style.line_height_ratio = ratio

        # Detect first-line paragraph indentation (first line starts noticeably right of body lines)
        rest_x0 = float(statistics.median([b[0] for b in line_boxes[1:]]))
        if line_boxes[0][0] - rest_x0 >= 6.0 and kind == "text":
            style.indented = True

    # Detect centered titles, captions, or short centered blocks
    if line_boxes and kind in {"doc_title", "paragraph_title", "caption"}:
        # Check whether the block itself is horizontally centered on the page
        page_cx = page_rect.width / 2.0
        rect_cx = (rect.x0 + rect.x1) / 2.0
        if kind == "doc_title" and abs(rect_cx - page_cx) <= page_rect.width * 0.06:
            # Verify the original lines are also centered within rect (not left-aligned wide title)
            if len(line_boxes) >= 2:
                mids = [((b[0] + b[2]) / 2.0) for b in line_boxes]
                if max(abs(m - page_cx) for m in mids) <= 18.0:
                    style.centered = True
            elif rect.width < page_rect.width * 0.72:
                style.centered = True
        elif kind == "caption" and len(line_boxes) == 1:
            if abs(rect_cx - page_cx) <= page_rect.width * 0.06 and rect.width < page_rect.width * 0.75:
                style.centered = True

    return style


def _text_to_html_fragment(text: str, asset_dir: Path) -> tuple[str, float]:
    """Convert translated text (with LaTeX $...$, inline HTML tags, **bold**) to MuPDF HTMLBox fragment.

    Returns (html_fragment, max_math_em).
    """
    if not text:
        return "", 0.0
    out: list[str] = []
    max_math_em = 0.0
    pos = 0
    for m in INLINE_HTML_TOKEN_RE.finditer(text):
        if m.start() > pos:
            plain = re.sub(r"\\([*_`#\[\]<>])", r"\1", text[pos : m.start()])
            out.append(html_lib.escape(plain))
        tok = m.group(0)
        low = tok.lower()
        if low.startswith("<sup>") and low.endswith("</sup>"):
            inner, sub_em = _text_to_html_fragment(tok[5:-6], asset_dir)
            max_math_em = max(max_math_em, sub_em)
            out.append(f"<sup>{inner}</sup>")
        elif low.startswith("<sub>") and low.endswith("</sub>"):
            inner, sub_em = _text_to_html_fragment(tok[5:-6], asset_dir)
            max_math_em = max(max_math_em, sub_em)
            out.append(f"<sub>{inner}</sub>")
        elif low.startswith("<u>") and low.endswith("</u>"):
            inner, sub_em = _text_to_html_fragment(tok[3:-4], asset_dir)
            max_math_em = max(max_math_em, sub_em)
            out.append(f"<u>{inner}</u>")
        elif (low.startswith("<i>") and low.endswith("</i>")) or (low.startswith("<em>") and low.endswith("</em>")):
            cut = 3 if low.startswith("<i>") else 4
            inner, sub_em = _text_to_html_fragment(tok[cut : -(cut + 1)], asset_dir)
            max_math_em = max(max_math_em, sub_em)
            out.append(f"<i>{inner}</i>")
        elif (low.startswith("<b>") and low.endswith("</b>")) or (low.startswith("<strong>") and low.endswith("</strong>")):
            cut = 3 if low.startswith("<b>") else 8
            inner, sub_em = _text_to_html_fragment(tok[cut : -(cut + 1)], asset_dir)
            max_math_em = max(max_math_em, sub_em)
            out.append(f"<b>{inner}</b>")
        elif tok.startswith("**") and tok.endswith("**") and len(tok) > 4:
            inner, sub_em = _text_to_html_fragment(tok[2:-2], asset_dir)
            max_math_em = max(max_math_em, sub_em)
            out.append(f"<b>{inner}</b>")
        elif tok.startswith("[") and tok.endswith(")") and MD_LINK_PARSE_RE.match(tok):
            lm = MD_LINK_PARSE_RE.match(tok)
            inner, sub_em = _text_to_html_fragment(lm.group(1), asset_dir)
            max_math_em = max(max_math_em, sub_em)
            out.append(inner)
        else:
            latex, is_disp = strip_math_delimiters(tok)
            rendered = write_math_png(latex, asset_dir, display=is_disp, size=12.0, zoom=4.0)
            if rendered is not None:
                fname, meta = rendered
                h_em = min(max(meta.height / 12.0 * 0.94, 0.88), 2.05)
                max_math_em = max(max_math_em, h_em)
                va_em = -round(meta.baseline_ratio * h_em, 3)
                out.append(
                    f'<img class="math" src="{fname}" style="height:{h_em:.2f}em; vertical-align:{va_em:.3f}em;"/>'
                )
            else:
                out.append(f"<i>{html_lib.escape(latex)}</i>")
        pos = m.end()
    if pos < len(text):
        plain = re.sub(r"\\([*_`#\[\]<>])", r"\1", text[pos:])
        out.append(html_lib.escape(plain))
    return "".join(out), max_math_em


def _compute_target_typography(
    rect: pymupdf.Rect,
    kind: str,
    orig: OrigBlockStyle,
    bg_rgb: tuple[float, float, float],
    continues_prev: bool,
) -> tuple[float, float, str, str, str]:
    """Return (font_size_pt, line_height, text_color_hex, text_align, text_indent)."""
    # 1. Font size anchored to original PDF span size (slightly boosted for Songti readability)
    if kind == "doc_title":
        base = (orig.font_size * 0.96) if orig.font_size else min(max(rect.height * 0.50, 14.0), 17.5)
        fsize = min(max(base, 13.0), 18.0)
        lh = 1.28
    elif kind == "paragraph_title":
        base = (orig.font_size * 1.05) if orig.font_size else 11.0
        fsize = min(max(base, 10.2), 13.5)
        lh = 1.28
    elif kind in {"caption", "footnote", "page_footnote"}:
        base = (orig.font_size * 1.06) if orig.font_size else 9.0
        fsize = min(max(base, 8.6), 10.5)
        lh = 1.32
    else:
        # Body text: match original size with slight Songti boost; use roomier line-height for double-spaced manuscripts
        base = (orig.font_size * 1.08) if orig.font_size else 10.2
        fsize = min(max(base, 9.6), 12.2)
        if orig.line_height_ratio and orig.line_height_ratio >= 1.55:
            lh = min(max(orig.line_height_ratio * 0.84, 1.48), 1.72)
        else:
            lh = min(max((orig.line_height_ratio or 1.35) * 1.03, 1.36), 1.50)

    # 2. Contrast-safe text color (preserve colored titles/links, guarantee white on dark banners)
    bg_lum = _luminance(bg_rgb)
    if bg_lum < 0.45:
        color_hex = "#ffffff"
    else:
        # Check if original color is legible on light background
        r = int(orig.text_color_hex[1:3], 16) / 255.0
        g = int(orig.text_color_hex[3:5], 16) / 255.0
        b = int(orig.text_color_hex[5:7], 16) / 255.0
        orig_lum = _luminance((r, g, b))
        color_hex = orig.text_color_hex if orig_lum <= 0.55 else "#111111"

    # 3. Alignment & Chinese first-line indentation
    align = "center" if orig.centered else "left"
    indent = "2em" if (kind == "text" and not continues_prev and orig.indented and not orig.centered) else "0"
    return fsize, lh, color_hex, align, indent


def _collect_page_overlays(
    page_data: dict[str, Any],
    page_rect: pymupdf.Rect,
    *,
    translate_tables: bool = False,
) -> list[tuple[pymupdf.Rect, str, str, str, bool]]:
    """Return list of (pdf_rect, source_text, translated_text, style_kind, continues_prev) for one page."""
    w, h = page_rect.width, page_rect.height
    overlays: list[tuple[pymupdf.Rect, str, str, str, bool]] = []

    def _to_rect(bbox: list[float] | None) -> pymupdf.Rect | None:
        if not bbox or len(bbox) != 4:
            return None
        x0, y0, x1, y1 = bbox
        if max(abs(x0), abs(y0), abs(x1), abs(y1)) <= 1.05:
            r = pymupdf.Rect(x0 * w, y0 * h, x1 * w, y1 * h)
        else:
            r = pymupdf.Rect(x0, y0, x1, y1)
        # Keep tight horizontal bounds so two-column gutters stay crisp; tiny vertical breathing room
        r = pymupdf.Rect(
            max(0.0, r.x0 - 0.4),
            max(0.0, r.y0 - 0.8),
            min(w, r.x1 + 0.6),
            min(h, r.y1 + 1.2),
        )
        return r if r.width >= 6 and r.height >= 6 else None

    for blk in page_data.get("blocks", []):
        btype = blk.get("type", "")
        if btype in SKIP_FIXED_TYPES:
            continue
        cont = bool(blk.get("continues_prev"))
        if "translated" in blk and btype not in {"table", "image", "chart"}:
            src = (blk.get("content") or "").strip()
            tr = (blk.get("translated") or "").strip()
            if tr and tr != src:
                rect = _to_rect(blk.get("bbox"))
                if rect is not None:
                    overlays.append((rect, src, tr, btype, cont))
        if translate_tables and "translated" in blk and btype == "table":
            src = (blk.get("content") or "").strip()
            tr_html = (blk.get("translated") or "").strip()
            if "<table" in tr_html.lower() and tr_html != src:
                rect = _to_rect(blk.get("bbox"))
                if rect is not None:
                    overlays.append((rect, src, tr_html, "table", False))
        if btype in {"image", "chart", "table", "code"}:
            for cap in blk.get("captions") or []:
                c_src = (cap.get("content") or "").strip()
                c_tr = (cap.get("translated") or "").strip()
                if c_tr and c_tr != c_src:
                    rect = _to_rect(cap.get("bbox"))
                    if rect is not None:
                        overlays.append((rect, c_src, c_tr, "caption", False))
            for fn in blk.get("footnotes") or []:
                f_src = (fn.get("content") or "").strip()
                f_tr = (fn.get("translated") or "").strip()
                if f_tr and f_tr != f_src:
                    rect = _to_rect(fn.get("bbox"))
                    if rect is not None:
                        overlays.append((rect, f_src, f_tr, "footnote", False))
    return overlays


def render_fixed_layout_pdf(
    original_pdf: Path,
    translated_structured: dict[str, Any],
    output_pdf: Path,
    *,
    translate_tables: bool = False,
) -> Path:
    """Erase original text inside translated bounding boxes and typeset translated text in place."""
    original_pdf = Path(original_pdf).resolve()
    output_pdf = Path(output_pdf).resolve()
    output_pdf.parent.mkdir(parents=True, exist_ok=True)

    pages_by_idx = {
        int(p.get("page_idx", idx)): p
        for idx, p in enumerate(translated_structured.get("pages", []))
    }

    font_dirs, fixed_css = _resolve_fixed_fonts()

    with tempfile.TemporaryDirectory(prefix="fitz_fixed_") as td:
        asset_dir = Path(td)
        archive = pymupdf.Archive()
        for font_dir in font_dirs:
            if font_dir.exists():
                archive.add(str(font_dir))
        archive.add(str(asset_dir))

        doc = pymupdf.open(str(original_pdf))
        try:
            for page_idx in range(len(doc)):
                page_data = pages_by_idx.get(page_idx)
                if not page_data:
                    continue
                page = doc[page_idx]
                page_rect = page.rect
                raw_overlays = _collect_page_overlays(
                    page_data, page_rect, translate_tables=translate_tables
                )
                if not raw_overlays:
                    continue

                # Sample backgrounds & original styles BEFORE redacting
                bg_pix = page.get_pixmap(dpi=96, alpha=False)
                prepared: list[tuple[pymupdf.Rect, str, str, bool, tuple[float, float, float], OrigBlockStyle]] = []
                for rect, src, tr, kind, cont in raw_overlays:
                    bg = _sample_background_rgb(bg_pix, page_rect, rect)
                    # Preserve tiny journal banner badges (e.g. "PAPER", "View Article Online") on dark headers
                    if (
                        rect.y0 < page_rect.height * 0.18
                        and _luminance(bg) < 0.45
                        and len(src) <= 28
                        and kind != "doc_title"
                    ):
                        continue
                    # Also preserve tiny publisher icons/badges like "Check for updates" in top-left/top-right margin
                    if (
                        rect.y0 < page_rect.height * 0.24
                        and rect.width < page_rect.width * 0.16
                        and len(src) <= 20
                        and kind not in {"doc_title", "paragraph_title"}
                    ):
                        continue
                    orig_style = _extract_orig_block_style(page, rect, page_rect, kind)
                    prepared.append((rect, tr, kind, cont, bg, orig_style))

                if not prepared:
                    continue

                # Step 1: Redact original text (preserve embedded images & vector borders/lines!)
                for rect, _, _, _, bg, _ in prepared:
                    page.add_redact_annot(rect, fill=bg)
                page.apply_redactions(
                    images=pymupdf.PDF_REDACT_IMAGE_NONE,
                    graphics=pymupdf.PDF_REDACT_LINE_ART_NONE,
                )

                # Step 2: Typeset translated blocks with Songti/DengBold + adaptive sizing + high-DPI math
                for rect, text, kind, cont, bg, orig_style in prepared:
                    if kind == "table":
                        page.draw_rect(rect, color=None, fill=bg)
                        html = re.sub(
                            r"(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|(?<!\\)\$(?!\$)(?:\\.|[^$\n])+?(?<!\\)\$|\\\([\s\S]+?\\\))",
                            lambda m: _text_to_html_fragment(m.group(0), asset_dir)[0],
                            text,
                        )
                        page.insert_htmlbox(
                            rect,
                            html,
                            css=fixed_css,
                            archive=archive,
                            scale_low=0.38,
                        )
                        continue

                    frag, max_math_em = _text_to_html_fragment(text, asset_dir)
                    fsize, lh, color_hex, align, indent = _compute_target_typography(
                        rect, kind, orig_style, bg, cont
                    )
                    # Give paragraphs containing tall inline fractions/summations extra breathing room
                    if max_math_em > 1.38:
                        lh = max(lh, min(max_math_em * 0.92, 1.88))
                    cls = (
                        "title"
                        if (kind in {"doc_title", "paragraph_title"} or (kind == "caption" and orig_style.bold_dominant and len(text) < 45))
                        else ("caption" if kind in {"caption", "footnote", "page_footnote"} else "body")
                    )
                    html = (
                        f'<p class="{cls}" style="font-size:{fsize:.1f}pt; line-height:{lh:.2f}; '
                        f'color:{color_hex}; text-align:{align}; text-indent:{indent};">{frag}</p>'
                    )
                    page.insert_htmlbox(
                        rect,
                        html,
                        css=fixed_css,
                        archive=archive,
                        scale_low=0.48,
                    )

            try:
                doc.subset_fonts()
            except Exception:
                pass
            doc.save(str(output_pdf), garbage=4, deflate=True)
        finally:
            doc.close()

    return output_pdf


def merge_bilingual_pdf(
    original_pdf: Path,
    translated_pdf: Path,
    output_pdf: Path,
    *,
    mode: str = "side_by_side",  # "side_by_side" | "interleaved"
) -> Path:
    """Create a bilingual comparison PDF (side-by-side spread or alternating pages)."""
    output_pdf = Path(output_pdf).resolve()
    output_pdf.parent.mkdir(parents=True, exist_ok=True)

    src_doc = pymupdf.open(str(original_pdf))
    tr_doc = pymupdf.open(str(translated_pdf))
    out_doc = pymupdf.open()
    try:
        n_pages = min(len(src_doc), len(tr_doc))
        for i in range(n_pages):
            r_src = src_doc[i].rect
            r_tr = tr_doc[i].rect
            if mode == "side_by_side":
                gap = 8.0
                spread_w = r_src.width + r_tr.width + gap
                spread_h = max(r_src.height, r_tr.height)
                new_page = out_doc.new_page(width=spread_w, height=spread_h)
                new_page.show_pdf_page(
                    pymupdf.Rect(0, 0, r_src.width, r_src.height), src_doc, i
                )
                new_page.draw_line(
                    pymupdf.Point(r_src.width + gap / 2, 16),
                    pymupdf.Point(r_src.width + gap / 2, spread_h - 16),
                    color=(0.82, 0.85, 0.90),
                    width=0.6,
                )
                new_page.show_pdf_page(
                    pymupdf.Rect(r_src.width + gap, 0, spread_w, r_tr.height), tr_doc, i
                )
            else:
                p1 = out_doc.new_page(width=r_src.width, height=r_src.height)
                p1.show_pdf_page(r_src, src_doc, i)
                p2 = out_doc.new_page(width=r_tr.width, height=r_tr.height)
                p2.show_pdf_page(r_tr, tr_doc, i)

        out_doc.save(str(output_pdf), garbage=4, deflate=True)
    finally:
        out_doc.close()
        src_doc.close()
        tr_doc.close()
    return output_pdf
