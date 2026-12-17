"""Recover a local face after a generated subset dropped an unused glyph.

Only the cache knows the association. No path, source text, or original font
identifier is written to a PDF. The file remains fully usable on other hosts.
"""
import hashlib
import re
import unicodedata
from pathlib import Path


def _entry(program, cmap):
    from font_similarity import cache_file
    identity = hashlib.sha256(program).hexdigest() + hashlib.sha256(cmap).hexdigest()
    return cache_file("own-subset-v1", identity)


def remember(doc, font, cmap, sources):
    """Record the actual output program and CMap, never the caller's file name."""
    from font_similarity import publish_cache
    key = sources.get(font[4])
    if not key or not re.fullmatch(r"[a-f0-9]{32}", key):
        return
    try:
        program = doc.extract_font(font[0])[3]
        if program and cmap:
            publish_cache(_entry(program, cmap), key.encode("ascii"))
    except (OSError, ValueError, RuntimeError):
        pass  # Editing must work with an empty or read-only cache.


def recover(font, embedded, face, coverage, key):
    """A subset may reuse the source only if its visible mappings still agree."""
    if (not embedded or font.get("/Encoding") != "/Identity-H" or
            font.get("/FolioGIDEncoding") != "/Identity" or not coverage):
        return key
    try:
        import fitz
        from font_match import load_font
        cmap = font["/ToUnicode"].get_object().get_data()
        path = _entry(embedded, cmap)
        if not path.is_file() or path.stat().st_size != 32:
            return key
        parent = path.read_text("ascii")
        if parent == key or not re.fullmatch(r"[a-f0-9]{32}", parent):
            return key
        candidate = load_font(parent)
        if not candidate or not set(coverage) <= candidate["coverage"]:
            return key
        # A different CID remap or caller-edited PDF widths cannot inherit
        # another font's metrics just by keeping a copy of its subset stream.
        data = Path(candidate["path"]).read_bytes()
        if hashlib.sha256(data).hexdigest()[:32] != parent:
            return key
        original = fitz.Font(fontbuffer=data)
        for cp in coverage:
            if face.has_glyph(cp) != original.has_glyph(cp):
                return key
            advance = face.glyph_advance(cp)
            # The subsetter zeroes unused separators and formatting controls
            # even though they remain in the font's Unicode map.
            if not advance and unicodedata.category(chr(cp))[0] in ("C", "Z", "M"):
                continue
            if abs(advance - original.glyph_advance(cp)) > .00051:
                return key
        return parent
    except (OSError, KeyError, AttributeError, ValueError, RuntimeError, TypeError):
        return key
