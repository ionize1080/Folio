"""Keep different CID outlines for the same Unicode scalar on an editable run.

For example, a small-cap e and an ordinary e may share one ToUnicode value.
The original two-byte identity codes tell them apart. Derived faces differ only
in their Unicode lookup, never in the source strings or their reading order.
"""
from hashlib import sha256
from struct import iter_unpack

from ligatures import mapped_scalar


def identity_codes(operation, single_byte=False):
    from pypdf.generic import TextStringObject
    args, op = operation
    if op not in (b'TJ', b'Tj', b"'", b'"'):
        return
    for value in args[0] if op == b'TJ' else args[-1:]:
        if not isinstance(value, (str, bytes)):
            continue
        raw = value.original_bytes if isinstance(value, TextStringObject) else bytes(value)
        if single_byte:
            yield from raw
            continue
        if len(raw) % 2:
            raise ValueError('Invalid identity code length')
        for code, in iter_unpack('>H', raw):
            yield code


class CIDVariants:
    """Build a face lazily for each additional outline, shared across runs."""
    def __init__(self, blob, name, mapping, cmap, duplicates, cids, gid_map, base_key, *, single_byte=False):
        self.blob, self.name = blob, name
        self.single_byte = single_byte
        self.mapping, self.cmap = mapping, cmap
        self.layers = {}
        self.keys = {0: base_key}
        self.choice = {}
        # Bound derived faces even when a broken map gives every glyph the
        # same Unicode value. The limit is shared between page resources.
        ranks = {}
        for cp, glyphs in duplicates.items():
            for rank, gid in enumerate(sorted(glyphs, key=lambda g: (g != mapping[cp], g))):
                ranks[cp, gid] = rank
                if rank:
                    self.layers.setdefault(rank, {})[cp] = gid
        for code, text in cmap.items():
            if not isinstance(code, str) or len(code) != 1 or not isinstance(text, str):
                continue
            char = mapped_scalar(text)
            if len(char) != 1 or ord(char) not in duplicates:
                continue
            cid = ord(code)
            if cids is not None:
                gid = cids.get(cid, 0)
            elif gid_map is not None:
                gid = int.from_bytes(gid_map[2*cid:2*cid+2], 'big')
            else:
                gid = cid
            rank = ranks.get((ord(char), gid))
            if rank is not None:
                self.choice[cid] = rank

    def _key(self, rank, budget):
        if rank not in self.keys:
            from font_match import CACHE, prepared_font, populated_coverage
            from font_cache import publish_font
            from browser_fonts import BROWSER_READY_VERSION
            if budget[0] < len(self.blob) or budget[1] <= 0:
                raise ValueError('Too many distinct glyph variants')
            budget[0] -= len(self.blob)
            budget[1] -= 1
            mapping = {**self.mapping, **self.layers[rank]}
            blob = prepared_font(self.blob, mapping)
            coverage = populated_coverage(blob, mapping.keys())
            key = sha256(blob).hexdigest()[:32]
            publish_font(CACHE, key, blob, dict(
                name=self.name, coverage=sorted(coverage), coverageVersion=3,
                browserReadyVersion=BROWSER_READY_VERSION))
            self.keys[rank] = key
        return self.keys[rank]

    def assign(self, obj, operation, budget):
        codes = list(identity_codes(operation, self.single_byte))
        ranks = {self.choice[c] for c in codes if c in self.choice}
        if not ranks or ranks == {0}:
            return
        if len(ranks) == 1:
            obj['fontKey'] = self._key(next(iter(ranks)), budget)
            return
        # Only split a mixed text show when the original bytes align with the
        # exact extracted text. Offsets are in UTF-16, just like editor runs.
        text = obj['text'].replace('\r', '').replace('\n', '')
        cursor = offset = 0
        spans = []
        for code in codes:
            source = self.cmap.get(chr(code))
            if not source or not text.startswith(source, cursor):
                raise ValueError('Ambiguous glyph offsets')
            rank = self.choice.get(code)
            if rank is not None and (not spans or rank != spans[-1][1]):
                spans.append((offset if spans else 0, rank))
            offset += len(source.encode('utf-16-le')) // 2
            cursor += len(source)
        if text[cursor:].strip(' '):
            raise ValueError('Ambiguous glyph offsets')
        obj['fontSpans'] = [{'start': start, 'fontKey': self._key(rank, budget)}
                            for start, rank in spans]
