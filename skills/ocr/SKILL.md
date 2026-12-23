---
name: ocr
description: Extract text from scanned PDFs, page images, screenshots and photos of text with no system tesseract needed - a self-bootstrapping OCR script backed by rapidocr (ONNX) in an isolated uv environment. Use whenever a PDF has no text layer or pypdf extract_text returns empty/garble, when a document is a scan (old books, archival records, parish registers, certificates, invoices), when the user uploads an image containing text and wants it read, or when anyone says OCR, "read this scan", "extract text from this PDF", "can you read this image", even if tesseract or other OCR tooling is missing. Also the tool to reach for before giving up on an unreadable PDF.
---

# OCR for scans and images

Read text out of scanned PDFs and images without installing anything system-wide.
The bundled script bootstraps its own Python environment with `uv` (rapidocr, an
ONNX OCR engine, plus pillow and pypdf) and caches it - the first run takes a
minute to download packages, later runs start instantly. No tesseract, no root.

## Usage

```sh
~/.config/opencode/skills/ocr/scripts/ocr.py <input.pdf|image> [more inputs...] [options]
```

Common options:

| Option | Meaning |
|---|---|
| `--grep PATTERN[,PATTERN]` | Print only matching lines with context - ideal for hunting surnames or terms in a long scan |
| `--pages 1-10,15` | OCR only these pages of a PDF (1-based) |
| `--out FILE` | Where to write the text (default: `<input>.ocr.txt` beside the input) |
| `--stdout` | Also print the full text to the terminal |
| `--json` | Print per-page stats as JSON instead of the human summary |
| `--max-dim N` | Cap the long edge of each page image before OCR (default 2200 px) |
| `--dpi N` | Resolution used when a PDF page must be rendered instead of extracted (default 200) |

Examples:

```sh
# Is a PDF a scan? OCR the first pages and look for a surname
ocr/scripts/ocr.py book.pdf --pages 1-5 --grep "Surname,Firstname"

# Read a screenshot or photo
ocr/scripts/ocr.py screenshot.png --stdout

# Full OCR of a 300-page scan into a text file
ocr/scripts/ocr.py archive.pdf --out archive.txt
```

## How it works (and why it is robust)

- For each PDF page the script first pulls the embedded page images out with
  pypdf - that is the actual scan, lossless and fast.
- If a page has no usable images it falls back to the PDF text layer, and if
  there is neither it renders the page with pdfium (pypdfium2) at `--dpi`.
  So odd PDFs (CCITT/JBIG2 images, image masks, vector pages) still work.
- Every page image is OCR'd by rapidocr's multilingual model, then text is
  joined per page with `=== PAGE n ===` markers so quotes stay traceable.

## Extending

The script is deliberately one self-contained file; everything you may want to
change sits in a clearly named place near the top:

- **Add a dependency**: append it to `DEPS` (and import it). On the next run the
  bootstrap reinstalls the environment; the venv lives at
  `$OCR_VENV` (default `~/.cache/opencode-ocr/venv`). Delete that folder to
  rebuild from scratch.
- **Swap or tune the engine**: `get_engine()` returns the rapidocr engine -
  pass `RapidOCR(params=...)` there to change models or thresholds.
- **Different languages**: the default PP-OCRv4 model is multilingual and
  handles German, English and most Latin-script text. For other scripts or a
  lighter English-only model, configure the engine's rec model in
  `get_engine()` (see the rapidocr docs shipped in the venv).
- **Pin versions**: `DEPS` entries accept normal pip specifiers, e.g.
  `rapidocr-onnxruntime==1.4.4`.
- **Another output shape**: `main()` collects `pages = [(page_no, text)]` before
  formatting - add a formatter there for TEI, hOCR or JSONL output.

## Notes

- OCR output is machine reading, not a transcript: always verify names, numbers
  and dates against the original scan before citing them. Old prints with
  long-S (ſ), ligatures and broken type are exactly where OCR guesses.
- Scanned family registers (parish books) are often handwritten - OCR helps
  little there; it is strongest on printed type.
- The environment is per-user and shared across sessions, so the first OCR in
  any session reuses whatever was already downloaded.
