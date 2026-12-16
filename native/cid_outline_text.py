"""Recognise TrueType subsets exported as CID-keyed CFF without ToUnicode.

Some converters retain the source GIDs as CIDs and convert quadratics to
rounded cubics. A name or coincident GID alone is insufficient evidence. Only
use the Unicode labels when every contour and advance agrees with a local
face. Keep the embedded cubic font and present a review notice to the editor.
"""
from functools import lru_cache
import re

from fontTools.pens.basePen import BasePen
from fontTools.ttLib import TTFont


class _Contours(BasePen):
    """BasePen decomposes components and converts quadratics to cubics."""
    def __init__(self, glyphs):
        super().__init__(glyphs)
        self.paths = []
        self.segments = 0

    def _moveTo(self, point):
        if len(self.paths) >= 128:
            raise ValueError("Too many contours")
        self.paths.append([])
        self.point = self.start = point

    def _edge(self, *points):
        self.segments += 1
        if self.segments > 2048:
            raise ValueError("Too many curve segments")
        self.paths[-1].append((self.point, *points))
        self.point = points[-1]

    def _lineTo(self, point):
        if point != self.point:
            self._edge(point)

    def _curveToOne(self, a, b, end):
        self._edge(a, b, end)

    def _closePath(self):
        self._lineTo(self.start)


def _close(a, b):
    # Both programs must use 1000 units per em. Allow nearest-integer
    # conversion of control points only, including exact half-unit ties.
    return abs(a[0]-b[0]) <= .500001 and abs(a[1]-b[1]) <= .500001


def _same_path(a, b):
    if len(a) != len(b) or not a:
        return False
    for i, first in enumerate(b):
        if not _close(a[0][0], first[0]):
            continue
        if all(len(s) == len(t) and all(_close(p, q) for p, q in zip(s, t))
               for s, t in zip(a, b[i:] + b[:i])):
            return True
    return False


def _same_outline(a, b):
    if not a or len(a) != len(b):
        return False
    # A converter can reverse *all* contours and choose new starting points.
    # Do not allow independent reversals that would turn a hole into a fill.
    for reverse in (False, True):
        pending = list(b)
        for path in a:
            if reverse:
                path = [part[::-1] for part in path[::-1]]
            match = next((i for i, other in enumerate(pending) if _same_path(path, other)), None)
            if match is None:
                break
            pending.pop(match)
        if not pending:
            return True
    return False


def match_subset(top, face):
    if (getattr(top, 'ROS', None) != ('Adobe', 'Identity', 0)
            or list(top.FontMatrix) != [.001, 0, 0, .001, 0, 0]
            or any(fd.rawDict.get('FontMatrix') is not None for fd in getattr(top, 'FDArray', ()))
            or not 3 <= len(top.charset) <= 2049 or top.charset[0] != '.notdef'
            or 'glyf' not in face or face['head'].unitsPerEm != 1000):
        return None
    local = face.getGlyphSet()
    names = face.getGlyphOrder()
    chars = {}
    for cp, name in (face.getBestCmap() or {}).items():
        chars[name] = chr(cp) if name not in chars else None
    result = {}
    for name in top.charset[1:]:
        if not re.fullmatch(r'cid\d{5}', name):
            return None
        cid = int(name[3:])
        if not 0 < cid < len(names) or cid in result:
            return None
        char = chars.get(names[cid])
        if not char or not char.isprintable() or ord(char) > 0xffff:
            return None
        original = local[names[cid]]
        embedded = top.CharStrings[name]
        a, b = _Contours(local), _Contours(None)
        original.draw(a)
        embedded.draw(b)
        if abs(original.width - embedded.width) > .001:
            return None
        if char == ' ':
            if a.paths or b.paths:
                return None
        elif not _same_outline(a.paths, b.paths):
            return None
        result[cid] = (char, original.width)
    return result


@lru_cache(maxsize=16)
def _lookup(blob, key):
    from browser_fonts import read_cff
    from font_match import load_font
    local = load_font(key)
    if not local:
        return None
    _, top = read_cff(blob)
    with TTFont(local['path'], lazy=True, recalcTimestamp=False) as face:
        return match_subset(top, face)


def recover(font, blob, name):
    if ('/ToUnicode' in font or font.get('/Encoding') != '/Identity-H'
            or not blob.startswith(b'\x01') or len(blob) > 1024**2
            or not re.fullmatch(r'[A-Z]{6}\+[a-zA-Z0-9_-]+', name)):
        return None
    from font_resolver import resolve_name
    from text_advance import font_metrics
    family = re.sub(r'-(?:GBK-EUC|GB-EUC|ETen-B5|90ms-RKSJ)-H$', '', name.split('+')[1])
    system = resolve_name(family)
    if not system or system.get('fontResolution') != 'system-name':
        return None
    labels = _lookup(blob, system['fontKey'])
    if not labels:
        return None
    _, widths, default = font_metrics(font)
    if any(abs(widths.get(n, default)-w) > .51 for n, (_, w) in labels.items()):
        return None
    return {chr(cid): char for cid, (char, _) in labels.items()}


def suggest(obj, entry, operation, labels):
    if (not obj.get('flowEditable') or not obj.get('fontKey') or
            entry.get('semanticScopes') or entry.get('structureScopes') or
            'flowGroup' in entry or obj.get('renderMode') not in (0, 2)):
        return
    from cid_variants import identity_codes
    from symbolic_text import SYMBOL_REVIEW
    try:
        codes = [chr(code) for code in identity_codes(operation)]
    except ValueError:
        return
    glyphs = obj.get('glyphs', ())
    if (not codes or len(codes) != len(glyphs) or
            obj.get('text') != ''.join(codes) or
            any(code != g.get('text') or code not in labels for code, g in zip(codes, glyphs))):
        return
    obj.update(text=''.join(labels[c] for c in codes), outlineInferred=True,
               fontFallback=SYMBOL_REVIEW)
    for code, g in zip(codes, glyphs):
        g['text'] = labels[code]
