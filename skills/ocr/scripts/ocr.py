#!/usr/bin/env python3
"""OCR scanned PDFs and images - self-bootstrapping, no system tesseract.

First run creates an isolated uv environment (rapidocr + pillow + pypdf +
pypdfium2) under $OCR_VENV and re-executes itself inside it. Later runs reuse it.

Usage:
  ocr.py INPUT [INPUT...] [--grep PAT[,PAT]] [--pages 1-10,15] [--out FILE]
         [--stdout] [--json] [--max-dim N] [--dpi N] [--quiet]
"""

import argparse
import io
import json
import os
import re
import subprocess
import sys
from pathlib import Path

# ---------------------------------------------------------------- bootstrap --
# Extend this list to add dependencies; the next run installs them.
DEPS = ["pillow", "pypdf[image]", "pypdfium2", "rapidocr-onnxruntime"]
VENV = Path(os.environ.get("OCR_VENV", Path.home() / ".cache" / "opencode-ocr" / "venv"))


def _imports_ok():
    try:
        import PIL  # noqa: F401
        import pypdf  # noqa: F401
        import rapidocr_onnxruntime  # noqa: F401

        return True
    except ImportError:
        return False


def _bootstrap():
    py = VENV / "bin" / "python"
    print(f"[ocr] setting up the OCR environment in {VENV} (first run only)", file=sys.stderr)
    if not py.exists():
        subprocess.run(["uv", "venv", str(VENV), "--python", "3.13"], check=True)
    subprocess.run(["uv", "pip", "install", "--python", str(py), *DEPS], check=True)
    os.execv(str(py), [str(py), os.path.abspath(__file__), *sys.argv[1:]])


if not _imports_ok():
    if os.environ.get("OCR_BOOTSTRAPPED"):
        sys.exit("[ocr] environment is broken - delete %s and rerun" % VENV)
    os.environ["OCR_BOOTSTRAPPED"] = "1"
    _bootstrap()

from PIL import Image  # noqa: E402
from pypdf import PdfReader  # noqa: E402
from rapidocr_onnxruntime import RapidOCR  # noqa: E402

IMAGE_EXT = {".png", ".jpg", ".jpeg", ".tif", ".tiff", ".bmp", ".webp", ".gif"}


def get_engine():
    """The OCR engine. Configure RapidOCR(params=...) here to change models."""
    return RapidOCR()


def parse_pages(spec, total):
    """'1-10,15' -> sorted 0-based page indexes within 1..total."""
    if not spec:
        return list(range(total))
    wanted = set()
    for part in spec.split(","):
        part = part.strip()
        if "-" in part:
            a, b = part.split("-", 1)
            wanted.update(range(int(a), int(b) + 1))
        elif part:
            wanted.add(int(part))
    return sorted(p - 1 for p in wanted if 1 <= p <= total)


def page_sources(page, index, dpi, doc_path):
    """Yield (PIL image | None, text | None) for one PDF page."""
    try:
        imgs = list(page.images)
    except Exception:
        imgs = []
    got = []
    for img in imgs:
        try:
            got.append(Image.open(io.BytesIO(img.data)).convert("RGB"))
        except Exception:
            pass
    if got:
        yield from ((im, None) for im in got)
        return
    try:
        text = page.extract_text() or ""
    except Exception:
        text = ""
    if text.strip():
        yield None, text
        return
    try:  # last resort: render the page with pdfium
        import pypdfium2 as pdfium

        pdf = pdfium.PdfDocument(str(doc_path))
        bitmap = pdf[index].render(scale=dpi / 72)
        yield bitmap.to_pil().convert("RGB"), None
    except Exception:
        yield None, None


def ocr_image(engine, im, max_dim):
    w, h = im.size
    scale = min(1.0, max_dim / max(w, h))
    if scale < 1.0:
        im = im.resize((int(w * scale), int(h * scale)))
    result, _ = engine(im)
    return "\n".join(r[1] for r in result) if result else ""


def ocr_input(engine, path, pages_spec, max_dim, dpi):
    path = Path(path)
    suffix = path.suffix.lower()
    if suffix in IMAGE_EXT:
        im = Image.open(path).convert("RGB")
        yield 1, ocr_image(engine, im, max_dim)
        return
    if suffix != ".pdf":
        raise SystemExit(f"[ocr] unsupported input: {path}")
    reader = PdfReader(str(path))
    for index in parse_pages(pages_spec, len(reader.pages)):
        chunks = []
        for im, text in page_sources(reader.pages[index], index, dpi, path):
            chunks.append(text if im is None and text else ocr_image(engine, im, max_dim))
        yield index + 1, "\n".join(c for c in chunks if c)


def main():
    ap = argparse.ArgumentParser(description="OCR scanned PDFs and images.")
    ap.add_argument("inputs", nargs="+")
    ap.add_argument("--grep", help="comma-separated patterns to search for")
    ap.add_argument("--pages", help="PDF pages to OCR, e.g. 1-10,15")
    ap.add_argument("--out", help="output text file (default: <input>.ocr.txt)")
    ap.add_argument("--stdout", action="store_true", help="print the full text too")
    ap.add_argument("--json", action="store_true", help="print per-page stats as JSON")
    ap.add_argument("--max-dim", type=int, default=2200, help="max long edge of a page image")
    ap.add_argument("--dpi", type=int, default=200, help="render resolution for pages without images")
    ap.add_argument("--quiet", action="store_true")
    args = ap.parse_args()

    engine = get_engine()
    patterns = [re.compile(p.strip(), re.I) for p in args.grep.split(",") if p.strip()] if args.grep else []
    summary = []

    for name in args.inputs:
        pages = []
        for page_no, text in ocr_input(engine, name, args.pages, args.max_dim, args.dpi):
            pages.append((page_no, text))
            if not args.quiet:
                print(f"[ocr] {name} page {page_no}: {len(text)} chars", file=sys.stderr)
        body = "\n".join(f"\n=== PAGE {n} ===\n{t}" for n, t in pages)
        out = Path(args.out) if args.out and len(args.inputs) == 1 else Path(name + ".ocr.txt")
        out.write_text(body.strip() + "\n", encoding="utf-8")
        entry = {"input": name, "out": str(out), "pages": len(pages), "chars": len(body)}
        if patterns:
            hits = []
            lines = body.splitlines()
            for i, line in enumerate(lines):
                if any(p.search(line) for p in patterns):
                    ctx = lines[max(0, i - 1): i + 2]
                    hits.append({"line": i + 1, "match": line.strip(), "context": " ".join(c.strip() for c in ctx)})
            entry["hits"] = hits
        summary.append(entry)
        if args.stdout:
            print(body)
        if args.grep and not args.json:
            print(f"\n-- {name}: {len(entry.get('hits', []))} hit(s) for {args.grep}")
            for h in entry.get("hits", [])[:60]:
                print(f"  L{h['line']}: {h['context'][:220]}")

    if args.json:
        print(json.dumps(summary, ensure_ascii=False, indent=2))
    elif not args.quiet:
        for e in summary:
            print(f"{e['input']}: {e['pages']} page(s), {e['chars']} chars -> {e['out']}")


if __name__ == "__main__":
    main()
