"""Preserve document structure with a bounded object-graph recursion budget.

pypdf's documented cloning limit is Python's recursion limit, not a page limit.
Keep the complete root (tags, forms, outlines, attachments); never discard it to
make a difficult file save. Worker processes isolate this setting from the UI.
"""
import sys
from decimal import Decimal
from math import isfinite
from pypdf import PdfWriter
from pypdf.generic import FloatObject, DictionaryObject, ArrayObject, NameObject


class _JoinedName(ValueError):
    """A PDF separator was consumed as part of a name by the input parser."""


def _normalized_reader(reader):
    """Retokenize dictionaries only when an impossible NUL name was found.

    ISO 32000-2 7.2.3 includes NUL as white space. pypdf 6.10 can parse the
    palette base and upper bound in /DeviceRGB<NUL>255 as one name. A raw
    byte replacement would corrupt literal strings, embedded files and images.
    Let qpdf parse the object grammar and leave stream payloads encoded.
    """
    import io
    import pikepdf
    from pypdf import PdfReader
    source=reader.stream
    position=source.tell()
    buffer=io.BytesIO()
    try:
        source.seek(0)
        with pikepdf.open(source) as document:
            if len(document.pages)!=len(reader.pages):
                raise ValueError('规范化 PDF 分隔符后页数不符，原文已保留')
            document.save(buffer,fix_metadata_version=False,
                          stream_decode_level=pikepdf.StreamDecodeLevel.none,
                          object_stream_mode=pikepdf.ObjectStreamMode.disable)
    finally:
        source.seek(position)
    buffer.seek(0)
    return PdfReader(buffer)


class SourceFloat(FloatObject):
    """Serialize a cloned PDF real without pypdf's significant-digit rounding."""
    def myrepr(self):
        value=float(self)
        if not isfinite(value):
            raise ValueError('PDF 数值必须为有限数值')
        # PDF numbers cannot use exponent notation. Decimal expands the shortest
        # round-trip float representation without inventing further precision.
        return format(Decimal(repr(value)), 'f')

    def clone(self, pdf_dest, force_duplicate=False, ignore_fields=()):
        return self._reference_clone(SourceFloat(self), pdf_dest, force_duplicate)


def preserve_source_numbers(writer):
    """Keep untouched numeric values, including indirect and shared destinations.

    Walk only the already cloned graph: no stream decoding, reader mutation or
    process-wide patch to pypdf's number formatting is needed.
    """
    numbers={}
    def preserve(value):
        if isinstance(value,NameObject) and '\x00' in value:
            raise _JoinedName('PDF 名称含无效的空字符')
        if not isinstance(value,FloatObject) or isinstance(value,SourceFloat):return value
        identity=id(value)
        if identity not in numbers:
            exact=SourceFloat(value)
            if hasattr(value,'indirect_reference'):exact.indirect_reference=value.indirect_reference
            numbers[identity]=exact
        return numbers[identity]
    legacy={}
    seen=set();pending=[]
    for i,value in enumerate(writer._objects):
        writer._objects[i]=preserve(value)
        if isinstance(value,(DictionaryObject,ArrayObject)):
            pending.append((value,i+1,()))
        elif isinstance(value,NameObject) and not value.isascii():
            legacy[i+1]=[((),False)]
    while pending:
        value,root,path=pending.pop()
        if id(value) in seen:continue
        seen.add(id(value))
        if isinstance(value,DictionaryObject):
            for key,child in list(value.items()):
                if '\x00' in key:
                    raise _JoinedName('PDF 名称含无效的空字符')
                if not key.isascii():
                    legacy.setdefault(root,[]).append((path+(key,),True))
                value[key]=preserve(child)
                if isinstance(child,(DictionaryObject,ArrayObject)):pending.append((child,root,path+(key,)))
                elif isinstance(child,NameObject) and not child.isascii():
                    legacy.setdefault(root,[]).append((path+(key,),False))
        elif isinstance(value,ArrayObject):
            for i,child in enumerate(value):
                value[i]=preserve(child)
                if isinstance(child,(DictionaryObject,ArrayObject)):pending.append((child,root,path+(i,)))
                elif isinstance(child,NameObject) and not child.isascii():
                    legacy.setdefault(root,[]).append((path+(i,),False))
    if legacy:
        from pdf_names import restore_names
        restore_names(writer,legacy)
    return writer

def clone_document(reader, *, _retry=True):
    before=sys.getrecursionlimit()
    try:
        sys.setrecursionlimit(max(before,5000))
        writer=PdfWriter(clone_from=reader)
        # clone_from copies the catalog but can reset a 2.0 header to 1.3.
        # Keep both version indicators, including a higher catalog /Version.
        header=reader.pdf_header
        if header in ('%PDF-1.4','%PDF-1.5','%PDF-1.6','%PDF-1.7','%PDF-2.0') and header>writer.pdf_header:
            writer.pdf_header=header
        return preserve_source_numbers(writer)
    except _JoinedName:
        if not _retry or reader.is_encrypted:raise
        return clone_document(_normalized_reader(reader),_retry=False)
    except RecursionError as exc:
        raise ValueError('PDF 对象层级超过安全写入预算；原文件和编辑草稿已保留') from exc
    finally:
        sys.setrecursionlimit(before)


def remove_orphans(writer):
    """Trace references without decoding images or recompressing untouched streams."""
    from pypdf.generic import IndirectObject, DictionaryObject, ArrayObject
    live=set();seen=set();pending=[writer._root_object,writer._info]
    if getattr(writer,'_encrypt_entry',None) is not None:pending.append(writer._encrypt_entry)
    while pending:
        value=pending.pop()
        if isinstance(value,IndirectObject):
            if value.pdf is not writer:continue
            if value.idnum in live:continue
            live.add(value.idnum);value=value.get_object()
        identity=id(value)
        if identity in seen:continue
        seen.add(identity)
        ref=getattr(value,'indirect_reference',None)
        if ref is not None and ref.pdf is writer:live.add(ref.idnum)
        if isinstance(value,DictionaryObject):pending.extend(value.values())
        elif isinstance(value,ArrayObject):pending.extend(value)
    for i in range(len(writer._objects)):
        if i+1 not in live:writer._objects[i]=None
