"""Recover omitted ligature mappings in Folio's own Story output.

Story can paint a GSUB ligature which is absent from the Unicode cmap.
Use the embedded program before subsetting. Require an exact glyph sequence,
an unambiguous destination for every use and complete alignment of the page.
Never apply this repair to an imported content stream.
"""
from collections import defaultdict
from io import BytesIO
import re
import unicodedata


def direct_ligatures(data):
    from fontTools.ttLib import TTFont
    with TTFont(BytesIO(data), lazy=True) as font:
        if 'GSUB' not in font:
            return {}, {}
        cmap = font.getBestCmap() or {}
        substitutions = defaultdict(set)
        for lookup in font['GSUB'].table.LookupList.Lookup:
            if lookup.LookupType not in (4, 7):
                continue
            for subtable in lookup.SubTable:
                subtable = getattr(subtable, 'ExtSubTable', subtable)
                for first, items in getattr(subtable, 'ligatures', {}).items():
                    for lig in items:
                        if 1 <= len(lig.Component) < 16:
                            substitutions[font.getGlyphID(lig.LigGlyph)].add((first, *lig.Component))
        return cmap, substitutions


def _ligature(program, gid, text, pos):
    cmap, substitutions = program
    matches = set()
    for names in substitutions.get(gid, ()):
        candidate = text[pos:pos + len(names)]
        if len(candidate) == len(names) and all(
                not c.isspace() and cmap.get(ord(c)) == name for c, name in zip(candidate, names)):
            matches.add(candidate)
    return next(iter(matches)) if len(matches) == 1 else None


def _bfchar(pairs):
    entries = [b'<%04x> <%s>' % (gid, target.encode('utf-16-be').hex().encode('ascii'))
               for gid, target in sorted(pairs.items())]
    chunks = []
    for i in range(0, len(entries), 100):
        block = entries[i:i+100]
        chunks.extend([b'%d beginbfchar' % len(block), *block, b'endbfchar'])
    return b'\n'.join(chunks) + b'\n'


def _corrections(doc, blob, text):
    from pypdf import PdfReader
    from pypdf.generic import ContentStream
    from pypdf._cmap import get_encoding
    from cid_variants import identity_codes
    from content import TEXT
    reader = PdfReader(BytesIO(blob))
    page = reader.pages[0]
    fonts = page['/Resources']['/Font']
    stream = ContentStream(page['/Contents'], reader)
    encodings, programs = {}, {}
    changes = defaultdict(dict)
    font_name, stack, cursor = None, [], 0

    for args, op in stream.operations:
        if op == b'q':
            stack.append(font_name)
        elif op == b'Q':
            font_name = stack.pop()
        elif op == b'Tf':
            font_name = args[0]
        elif op in TEXT:
            if font_name not in encodings:
                ref = fonts.raw_get(font_name)
                font = ref.get_object()
                if font.get('/Subtype') != '/Type0' or font.get('/Encoding') != '/Identity-H':
                    return {}
                encodings[font_name] = (ref.idnum, font.raw_get('/ToUnicode').idnum,
                                        get_encoding(font)[1])
            font_ref, to_unicode, codes = encodings[font_name]
            for gid in identity_codes((args, op)):
                value = codes.get(chr(gid))
                if value and value.isspace():
                    continue
                while cursor < len(text) and text[cursor].isspace():
                    cursor += 1
                if cursor >= len(text):
                    return {}
                if not value or value == '\ufffd':
                    if not gid or value:  # Never override an explicit mapping.
                        return {}
                    if font_ref not in programs:
                        cid = fonts[font_name]['/DescendantFonts'][0].get_object()
                        if (cid.get('/Subtype') != '/CIDFontType2' or
                                cid.get('/CIDToGIDMap', '/Identity') != '/Identity'):
                            return {}
                        programs[font_ref] = direct_ligatures(doc.extract_font(font_ref)[3])
                    value = _ligature(programs[font_ref], gid, text, cursor)
                    if not value or changes[to_unicode].setdefault(gid, value) != value:
                        return {}
                if text.startswith(value, cursor):
                    cursor += len(value)
                elif value in ('-', '\xad') and text[cursor] in ('-', '\xad'):
                    cursor += 1
                elif len(value) == 1 and (0xfb00 <= ord(value) <= 0xfb06
                                           or 0xfb1d <= ord(value) <= 0xfdff
                                           or 0xfe70 <= ord(value) <= 0xfefc):
                    # Contextual forms precede a combined Arabic accent.
                    # Match their logical letters here, before logical_map
                    # can verify the whole line including that accent.
                    expanded = unicodedata.normalize('NFKC', value)
                    if not expanded or not text.startswith(expanded, cursor):
                        return {}
                    cursor += len(expanded)
                else:
                    return {}
    return changes if not text[cursor:].strip() else {}


def repair_story_ligatures(blob, text):
    import fitz
    # Skip ordinary text and already mapped scripts before parsing resources.
    if not any(unicodedata.category(c).startswith('M') for c in text):
        return blob
    try:
        with fitz.open(stream=blob, filetype='pdf') as doc:
            if len(doc) != 1 or not any(cp == 0xfffd and gid > 0
                    for span in doc[0].get_texttrace() for cp, gid, *_ in span['chars']):
                return blob
            changes = _corrections(doc, blob, text)
            if not changes:
                return blob
            for ref, pairs in changes.items():
                data = doc.xref_stream(ref)
                ends = list(re.finditer(rb'(?m)^endcmap\b', data))
                if len(ends) != 1:
                    return blob
                pos = ends[0].start()
                doc.update_stream(ref, data[:pos] + _bfchar(pairs) + data[pos:])
            return doc.tobytes()
    except (ValueError, TypeError, OSError, KeyError, IndexError, AttributeError, RuntimeError):
        # Retain the ordinary layout checks when shaping could not be proven.
        return blob
