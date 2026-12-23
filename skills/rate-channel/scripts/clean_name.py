#!/usr/bin/env python3
"""Clean a suggested Latin channel name the way the Newsmix analysis job does.

Mirror of `backend/crates/data-api/src/analysis/latin.rs` in mn-sv (keep in
sync), plus one step the job leaves out: fancy Unicode Latin letters are folded
to plain ones first (NFKC), so "𝐖𝐚𝐫 𝐍𝐞𝐰𝐬" becomes "War News" instead of being
kept as decoration. Then it keeps letters, digits and a small punctuation set,
turns emoji and other symbols into spaces, collapses whitespace, trims edge
punctuation, caps the length at 120 characters and rejects names that are
empty, still non-Latin or have no letter or digit.

Usage:
    python3 clean_name.py "⚡️ Donbas News — Live"   # -> Donbas News Live
    python3 clean_name.py "Новости"                  # -> rejected, exit 1
"""

import sys
import unicodedata

# Letters of the Latin script (with diacritics), plus the "fancy" mathematical
# Latin letters some channels use in their titles. Same ranges as latin.rs.
LATIN_RANGES = [
    (0x41, 0x5A), (0x61, 0x7A),
    (0xAA, 0xAA), (0xBA, 0xBA),
    (0xC0, 0xD6), (0xD8, 0xF6), (0xF8, 0x24F), (0x250, 0x2AF),
    (0x1D00, 0x1DBF), (0x1E00, 0x1EFF),
    (0x2C60, 0x2C7F), (0xA720, 0xA7FF), (0xAB30, 0xAB6F),
    (0xFB00, 0xFB06),
    (0xFF21, 0xFF3A), (0xFF41, 0xFF5A),
    (0x1D400, 0x1D7FF), (0x1F130, 0x1F189),
]

# Characters kept besides letters and digits.
ALLOWED = set(" -.,&'’()/!?:+#_")

# Edge characters trimmed off the result.
EDGES = " -,:'’/"

MAX_LENGTH = 120


def is_latin_letter(c: str) -> bool:
    code = ord(c)
    return any(low <= code <= high for low, high in LATIN_RANGES)


def has_non_latin(text: str) -> bool:
    """True when text has a letter outside the Latin script.

    Digits, spaces, punctuation and emoji are neutral.
    """
    return any(c.isalpha() and not is_latin_letter(c) for c in text)


def clean_name(raw: str):
    """The cleaned name, or None when nothing usable is left."""
    # Fold decoration that is technically Latin into plain letters:
    # mathematical bold, fullwidth, circled, ligatures, ...
    raw = unicodedata.normalize("NFKC", raw)
    kept = "".join(c if (c.isalnum() or c in ALLOWED) else " " for c in raw)
    joined = " ".join(kept.split())
    trimmed = joined.strip(EDGES)
    name = trimmed[:MAX_LENGTH].strip()
    if not name or has_non_latin(name) or not any(c.isalnum() for c in name):
        return None
    return name


if __name__ == "__main__":
    if len(sys.argv) < 2:
        sys.exit("usage: clean_name.py <suggested name>")
    cleaned = clean_name(" ".join(sys.argv[1:]))
    if cleaned is None:
        sys.exit(1)
    print(cleaned)
