"""Offline PDF decryption using the bundled libqpdf through pikepdf.
Passwords exist only in request memory and are never persisted or logged.
"""
from pathlib import Path

def _saslprep(value):
    """ISO 32000-2 §7.6.4, RFC 4013 and the RFC 3454 Unicode 3.2 tables."""
    import stringprep as sp
    from unicodedata import ucd_3_2_0
    mapped=''.join(' ' if sp.in_table_c12(c) else c
                   for c in value if not sp.in_table_b1(c))
    prepared=ucd_3_2_0.normalize('NFKC',mapped)
    prohibited=(sp.in_table_c12,sp.in_table_c21,sp.in_table_c22,sp.in_table_c3,
                sp.in_table_c4,sp.in_table_c5,sp.in_table_c6,sp.in_table_c7,
                sp.in_table_c8,sp.in_table_c9)
    if any(test(c) for c in prepared for test in prohibited):
        return None
    if any(map(sp.in_table_d1,prepared)) and (
            not sp.in_table_d1(prepared[0]) or not sp.in_table_d1(prepared[-1])
            or any(map(sp.in_table_d2,prepared))):
        return None
    return prepared


def _open_document(source,password):
    import pikepdf
    try:
        return pikepdf.open(source,password=password)
    except pikepdf.PasswordError:
        # Older security handlers and some producers use literal bytes.
        # Apply the standard Unicode representation only for revision 6.
        if password.isascii():
            raise
        normalized=_saslprep(password)
        if normalized is None or normalized==password:
            raise
        doc=pikepdf.open(source,password=normalized)
        if not doc.is_encrypted or doc.encryption.R!=6:
            doc.close()
            raise
        return doc


def _known_filters(obj):
    import pikepdf
    filters=obj.get('/Filter')
    names=list(filters) if isinstance(filters,pikepdf.Array) else [filters] if filters is not None else []
    return all(name in ('/ASCIIHexDecode','/ASCII85Decode','/LZWDecode',
                 '/FlateDecode','/RunLengthDecode','/CCITTFaxDecode','/JBIG2Decode',
                 '/DCTDecode','/JPXDecode') for name in names)


def _check_repair_source(pdf, signed, *, rebuilding=False, review_streams=()):
    import pikepdf
    if pdf.is_encrypted or signed or '/Perms' in pdf.Root:
        raise ValueError('无法修复有签名或已加密的 PDF，请从来源处获取完整副本')
    # Detached signatures can be absent from the form's field tree.
    for obj in pdf.objects:
        if isinstance(obj,pikepdf.Stream):
            # A damaged old xref stream is never copied into the new index.
            # Check the resulting reachable graph again without this exception.
            if rebuilding and obj.get('/Type')=='/XRef':
                continue
            if obj.objgen not in review_streams and not _known_filters(obj):
                raise ValueError('文档含不支持的流过滤器，无法保证内容完整，已停止修复')
        if isinstance(obj,pikepdf.Dictionary) and (
                obj.get('/Type') in ('/Sig','/DocTimeStamp') or '/ByteRange' in obj):
            raise ValueError('文档可能包含数字签名，已停止修复')


def repair_copy(pdf, args, info):
    """Re-serialize only an unsigned, unencrypted input after explicit consent."""
    import pikepdf
    _check_repair_source(pdf,info['signed'])
    if not info['pages']:
        raise ValueError('未找到可恢复的页面')
    if any('giving up on reading object' in w or 'unfilterable stream' in w for w in pdf.get_warnings()):
        raise ValueError('部分 PDF 对象或数据流无法恢复，原件保持不变')
    def geometry(doc):
        return [(tuple(p.mediabox),tuple(p.cropbox),int(p.obj.get('/Rotate',0))) for p in doc.pages]
    before=geometry(pdf)
    pdf.save(args['output'])
    with pikepdf.open(args['output'],attempt_recovery=False) as check:
        if check.is_encrypted or before!=geometry(check):
            raise ValueError('修复后页面结构发生变化，已停止打开')
    info.update(verified=True,repaired=True)


def _recovery_inventory(doc):
    """Compare what PDFium resolved before and after rebuilding the index.

    Load the Info dictionary *before* SaveAsCopy. On a reconstructed xref
    PDFium otherwise omits lazily resolved metadata from the new trailer.
    Do not decode image samples or flatten interactive content.
    """
    import hashlib
    import pypdfium2 as pdfium
    raw=pdfium.raw
    if raw.FPDF_GetSecurityHandlerRevision(doc)!=-1 or raw.FPDF_GetSignatureCount(doc)!=0:
        raise ValueError('无法修复有签名或已加密的 PDF，请从来源处获取完整副本')
    if not 0<len(doc)<=2000:
        raise ValueError('无法完整核对损坏文档的页面，已保留原文件')
    meta=doc.get_metadata_dict()
    bookmarks=[]
    for mark in doc.get_toc(max_depth=64):
        dest=mark.get_dest()
        bookmarks.append((mark.level,mark.get_title(),mark.get_count(),
                          (dest.get_index(),dest.get_view()) if dest else None))
    files=[doc.get_attachment(i).get_name() for i in range(doc.count_attachments())]
    pages=[]
    for i in range(len(doc)):
        page=doc[i]
        try:
            tp=page.get_textpage()
            try:
                text=hashlib.sha256(tp.get_text_bounded().encode('utf-8','surrogatepass')).digest()
            finally:
                tp.close()
            objects=tuple(o.type for o in page.get_objects(max_depth=1))
            pages.append((doc.get_page_label(i),page.get_mediabox(),page.get_cropbox(),
                          page.get_rotation(),raw.FPDFPage_GetAnnotCount(page),objects,text))
        finally:
            page.close()
    return meta,bookmarks,files,doc.is_tagged(),doc.get_formtype(),doc.get_pagemode(),pages


def indexed_edit_source(data):
    """Read a misplaced final index into a private working buffer for edits.

    The viewer may already have resolved this document. Accept an alternate
    parse only when the index is demonstrably misplaced and PDFium sees the
    same page, text, outline and attachment inventory. No source file is
    written. Object-stream and unsupported-filter repairs stay separate.
    """
    import io
    import re
    import pikepdf
    import pypdfium2 as pdfium
    if len(data)>64*1024**2:return None
    match=re.search(rb'startxref\s+([0-9]{1,16})\s+%%EOF\s*$',data[-4096:])
    if not match:return None
    pos=int(match[1])
    if re.match(rb'(?:xref\b|[0-9]+\s+[0-9]+\s+obj\b)',data[pos:pos+100]):return None
    source=io.BytesIO(data)
    out=io.BytesIO()
    with pikepdf.open(source) as pdf:
        _check_repair_source(pdf,False)
        if not pdf.pages or len(pdf.pages)>2000:return None
        if any('giving up on reading object' in w or 'unfilterable stream' in w
               for w in pdf.get_warnings()):return None
        pdf.save(out,stream_decode_level=pikepdf.StreamDecodeLevel.none,fix_metadata_version=False)
    result=out.getvalue()
    with pikepdf.open(io.BytesIO(result),attempt_recovery=False) as doc:
        _check_repair_source(doc,False)
    with pdfium.PdfDocument(data) as before,pdfium.PdfDocument(result) as after:
        if _recovery_inventory(before)!=_recovery_inventory(after):return None
    return result


def _check_xref_candidate(data):
    import re
    names=re.sub(rb'#([0-9A-Fa-f]{2})',lambda m:bytes([int(m[1],16)]),data) if b'#' in data else data
    if not re.search(rb'/Type\s*/XRef\b',names):
        raise ValueError('无法读取 PDF：文件可能损坏或使用不支持的加密方式')
    if re.search(rb'/(?:Encrypt|ByteRange|Perms|DocTimeStamp|Sig)\b',names):
        raise ValueError('无法修复有签名或已加密的 PDF，请从来源处获取完整副本')


def can_rebuild_xref(source):
    source = Path(source)
    if source.stat().st_size > 64*1024**2:
        return False
    try:
        _check_xref_candidate(source.read_bytes())
        return True
    except ValueError:
        return False


def _rebuild_xref(args, *, buffer=None):
    """Last resort for unreadable cross-reference streams, on a copy only.

    PDFium can reconstruct an index from object boundaries and object streams.
    Require a second parser to open the result without repair. Do not guess a
    codec for unknown object, image or content streams.
    """
    import io
    import pikepdf
    import pypdfium2 as pdfium
    source=Path(args['input'])
    if source.stat().st_size>64*1024**2:
        raise ValueError('无法完整核对损坏文档的页面，已保留原文件')
    data=source.read_bytes()
    _check_xref_candidate(data)
    interim=io.BytesIO()
    with pdfium.PdfDocument(data) as original:
        before=_recovery_inventory(original)
        version=original.get_version()
        original.save(interim,flags=pdfium.raw.FPDF_NO_INCREMENTAL,
                      version=20 if version==20 else 17)
    rebuilt=io.BytesIO()
    with pikepdf.open(interim,attempt_recovery=False) as copy:
        _check_repair_source(copy,False,rebuilding=True)
        if len(copy.pages)!=len(before[-1]):
            raise ValueError('修复后页面结构发生变化，已停止打开')
        copy.save(rebuilt)
    with pikepdf.open(rebuilt,attempt_recovery=False) as check:
        _check_repair_source(check,False)
        if check.get_warnings() or check.check_pdf_syntax():
            raise ValueError('部分 PDF 对象或数据流无法恢复，原件保持不变')
    with pdfium.PdfDocument(rebuilt.getvalue()) as result:
        if _recovery_inventory(result)!=before:
            raise ValueError('修复前后的文档信息或页面内容不一致，已保留原文件')
    if buffer is None:
        Path(args['output']).write_bytes(rebuilt.getvalue())
    else:
        buffer.write(rebuilt.getvalue())
        buffer.seek(0)
    return dict(needsPassword=False,encrypted=False,signed=False,pages=len(before[-1]),
                engine='PDFium + libqpdf',engineVersion=pikepdf.__libqpdf_version__,
                verified=True,repaired=True,rebuiltXref=True)


def process(args):
    import pikepdf
    if args['command']=='qpdf-repair' and Path(args['input']).resolve()==Path(args['output']).resolve():
        raise ValueError('修复副本必须另存到其他位置')
    password = args.pop('password', '')
    if not isinstance(password, str) or len(password) > 4096:
        raise ValueError('密码格式无效')
    try:
        pdf = _open_document(args['input'],password)
    except pikepdf.PasswordError:
        return {'needsPassword': True, 'message': '需要正确的文档密码'}
    except pikepdf.PdfError:
        if args['command']=='qpdf-repair' and not password:
            try:
                return _rebuild_xref(args)
            except (RuntimeError,OSError,TypeError,IndexError,OverflowError,pikepdf.PdfError):
                pass
        raise ValueError('无法读取 PDF：文件可能损坏或使用不支持的加密方式') from None
    finally:
        password = None
    with pdf:
        signed = False
        def scan(fields, depth=0):
            if depth > 32: return False
            for field in fields:
                if field.get('/FT') == '/Sig' and field.get('/V'): return True
                if scan(field.get('/Kids', []), depth + 1): return True
            return False
        try: signed = scan(pdf.Root.get('/AcroForm', {}).get('/Fields', []))
        except (ValueError, TypeError): pass
        info = {'needsPassword': False, 'encrypted': pdf.is_encrypted, 'signed': signed,
                'pages': len(pdf.pages), 'engine': 'libqpdf', 'engineVersion': pikepdf.__libqpdf_version__}
        if args['command'] == 'qpdf-repair':
            try:
                repair_copy(pdf,args,info)
            except ValueError:
                if args.get('allowReview') is not True or signed or pdf.is_encrypted:
                    raise
                from review_recovery import recover_review
                if not recover_review(args, info):
                    raise
        elif args['command'] == 'qpdf-decrypt':
            # Save rewrites object structure only, without rasterizing or flattening.
            pdf.save(args['output'], encryption=False)
            with pikepdf.open(args['output']) as check:
                if check.is_encrypted or len(check.pages) != info['pages']:
                    raise ValueError('解密结果校验失败')
            info['verified'] = True
        return info
