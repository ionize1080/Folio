"""Recover legacy names during cloning, without re-encoding ordinary names."""
from pypdf.generic import NameObject


class SourceName(NameObject):
    """A PDF name is a sequence of bytes (ISO 32000-2, 7.3.5).

    pypdf decodes names using UTF-8, GBK or Latin-1 and emits UTF-8 on write.
    For a legacy CJK /BaseFont that can turn a readable page into mojibake.
    Preserve the decoded spelling for lookups and the bytes for serialization.
    """

    def __new__(cls, value, raw):
        name = super().__new__(cls, value)
        name.raw = raw
        return name

    def renumber(self):
        return b"/" + b"".join(
            b"#%02X" % c if c < 33 or c > 126 or c in b"#()<>[]{}/%" else bytes([c])
            for c in self.raw[1:])

    def clone(self, pdf_dest, force_duplicate=False, ignore_fields=()):
        return self._reference_clone(SourceName(self, self.raw), pdf_dest, force_duplicate)


def _matches(raw, name):
    for encoding in NameObject.CHARSETS:
        try:
            return raw.decode(encoding) == name
        except UnicodeDecodeError:
            continue
    return False


def _source_key(owner, key):
    if isinstance(key, int) or key.isascii():
        return key
    exact = key.encode("utf-8")
    if exact in owner:
        return exact
    for candidate in owner.keys():
        raw = candidate.encode("utf-8", "surrogateescape")
        if _matches(raw, key):
            return raw
    raise KeyError(key)


def _restore(source, dest, path, is_key):
    import pikepdf
    owner = None
    for index, key in enumerate(path):
        original_key = _source_key(source, key)
        owner = dest
        if is_key and index == len(path) - 1:
            break
        dest = dest[key]
        source = source[original_key]
    if is_key:
        name = path[-1]
        raw = original_key
    elif isinstance(source, pikepdf.Name):
        name = dest
        raw = bytes(source)
    else:
        return None
    if not _matches(raw, name) or raw == name.encode("utf-8"):
        return None
    replacement = SourceName(name, raw)
    if hasattr(name, "indirect_reference"):
        replacement.indirect_reference = name.indirect_reference
    if not path:
        return replacement
    if is_key:
        owner[replacement] = owner.pop(name)
    else:
        owner[path[-1]] = replacement
    return None


def restore_names(writer, paths):
    """Read only the containing objects, never page streams or font programs."""
    import pikepdf
    for mapping in writer._id_translated.values():
        reader = mapping.get("PreventGC")
        if reader is None or reader.is_encrypted:
            continue
        source_ids = {v: k for k, v in mapping.items() if isinstance(k, int) and v in paths}
        if not source_ids:
            continue
        stream = reader.stream
        position = stream.tell()
        try:
            stream.seek(0)
            with pikepdf.open(stream) as doc:
                for new, old in source_ids.items():
                    generation = next((g for g, objects in reader.xref.items() if g != 65535 and old in objects), 0)
                    obj = doc.get_object(old, generation)
                    for path, is_key in paths[new]:
                        try:
                            replacement = _restore(obj, writer._objects[new - 1], path, is_key)
                        except (KeyError, IndexError, TypeError, ValueError):
                            # A repaired dictionary may have lost this item. Do
                            # not infer its bytes from an unrelated occurrence.
                            continue
                        if replacement is not None:
                            writer._objects[new - 1] = replacement
        finally:
            stream.seek(position)
