"""Shared LaTeX math detection and local SVG/PNG rendering utilities (ziamath + resvg)."""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import resvg_py
import ziamath as zm

# Use inline <path> instead of <symbol>/<use> for maximum PDF/SVG compatibility
zm.config.svg2 = False

# Matches display math ($$...$$, \[...\]) or inline math ($...$, \(...\))
MATH_TOKEN_RE = re.compile(
    r"(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|(?<!\\)\$(?!\$)(?:\\.|[^$\n])+?(?<!\\)\$|\\\([\s\S]+?\\\))"
)

# Matches inline HTML tags like <sup>21</sup>, <sub>max</sub>, <u>...</u>, <i>...</i>
HTML_INLINE_RE = re.compile(
    r"(<(?:sup|sub|u|i|em|b|strong)>[\s\S]*?</(?:sup|sub|u|i|em|b|strong)>)",
    re.IGNORECASE,
)

VIEWBOX_RE = re.compile(
    r'viewBox="\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*"'
)

TAG_RE = re.compile(r"\\tag\*?\{([^}]*)\}")


def extract_equation_tag(latex: str) -> tuple[str, str | None]:
    """Strip \\tag{...} from display LaTeX so ziamath doesn't inflate SVG width to 626pt.

    Returns (clean_latex, tag_text_or_None).
    """
    m = TAG_RE.search(latex)
    if not m:
        return latex.strip(), None
    tag_text = m.group(1).strip()
    clean = TAG_RE.sub("", latex).strip()
    return clean, tag_text or None


@dataclass(frozen=True)
class RenderedMath:
    svg: str
    width: float
    height: float
    ascent: float
    descent: float
    baseline_ratio: float  # descent / height, used for vertical alignment


def strip_math_delimiters(expr: str) -> tuple[str, bool]:
    """Return (inner_latex, is_display)."""
    s = expr.strip()
    if s.startswith("$$") and s.endswith("$$"):
        return s[2:-2].strip(), True
    if s.startswith(r"\[") and s.endswith(r"\]"):
        return s[2:-2].strip(), True
    if s.startswith(r"\(") and s.endswith(r"\)"):
        return s[2:-2].strip(), False
    if s.startswith("$") and s.endswith("$"):
        return s[1:-1].strip(), False
    return s, False


def _sanitize_latex_for_ziamath(latex: str) -> str:
    """Normalize common OCR LaTeX quirks so ziamath parses them cleanly."""
    s = latex.strip()
    # Always strip \tag{...} before ziamath rendering so SVG bbox fits the formula tightly
    s = TAG_RE.sub("", s).strip()
    # Replace \text{...} with \mathrm{...} if needed, normalize spacing commands
    s = s.replace(r"\operatorname*", r"\operatorname")
    s = s.replace(r"\displaystyle", "")
    s = s.replace(r"\textstyle", "")
    s = s.replace(r"\left.", "").replace(r"\right.", "")
    # ziamath prefers \mathrm over \rm
    s = re.sub(r"\\rm\s+", r"\\mathrm ", s)
    return s


@lru_cache(maxsize=2048)
def render_latex_math(latex: str, *, display: bool = False, size: float = 12.0) -> RenderedMath | None:
    """Render a LaTeX expression to SVG via ziamath. Returns None on parse failure."""
    cleaned = _sanitize_latex_for_ziamath(latex)
    if not cleaned:
        return None
    for candidate in (cleaned, re.sub(r"\\text\{([^}]*)\}", r"\\mathrm{\1}", cleaned)):
        try:
            obj = zm.Latex(candidate, size=size, inline=not display)
            svg = obj.svg()
            m = VIEWBOX_RE.search(svg)
            if m:
                _, y0, w, h = map(float, m.groups())
                ascent = max(0.0, -y0)
                descent = max(0.0, h - ascent)
                ratio = descent / h if h > 0 else 0.2
            else:
                w, h, ascent, descent, ratio = 20.0, size, size * 0.8, size * 0.2, 0.2
            return RenderedMath(
                svg=svg,
                width=max(w, 1.0),
                height=max(h, 1.0),
                ascent=ascent,
                descent=descent,
                baseline_ratio=min(max(ratio, 0.0), 0.55),
            )
        except Exception:
            continue
    return None


def write_math_svg(latex: str, out_dir: Path, *, display: bool = False, size: float = 12.0) -> tuple[str, RenderedMath] | None:
    """Write SVG file into `out_dir` and return (filename, RenderedMath)."""
    rendered = render_latex_math(latex, display=display, size=size)
    if rendered is None:
        return None
    digest = hashlib.sha1(f"{display}:{size}:{latex}".encode("utf-8")).hexdigest()[:12]
    fname = f"math_{digest}.svg"
    fpath = out_dir / fname
    if not fpath.exists():
        fpath.write_text(rendered.svg, encoding="utf-8")
    return fname, rendered


def write_math_png(
    latex: str,
    out_dir: Path,
    *,
    display: bool = False,
    size: float = 12.0,
    zoom: float = 4.0,
) -> tuple[str, RenderedMath] | None:
    """Render LaTeX to a crisp high-DPI PNG via ziamath + resvg for PyMuPDF HTMLBox."""
    rendered = render_latex_math(latex, display=display, size=size)
    if rendered is None:
        return None
    digest = hashlib.sha1(f"{display}:{size}:{zoom}:{latex}".encode("utf-8")).hexdigest()[:12]
    fname = f"math_{digest}.png"
    fpath = out_dir / fname
    if not fpath.exists():
        png_bytes = resvg_py.svg_to_bytes(svg_string=rendered.svg, zoom=int(max(2, round(zoom))))
        fpath.write_bytes(png_bytes)
    return fname, rendered
