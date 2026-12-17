"""Restore Unicode cmap for embedded TrueType subsets; keep original glyph outlines/metrics.
The cache is shared by the inspect and Story processes and keyed only by content hashes.
"""
import base64,hashlib,io,json,math,re,struct,tempfile,sys
from pathlib import Path
from functools import lru_cache
from collections import OrderedDict
from type3_restore import BitmapGlyphError
# Embedded Windows Python must resolve the shipped converter on the first CID font,
# without relying on a previous Type1/browser-font request to alter sys.path.
sys.path.insert(0,str(Path(__file__).parent/'vendor'))
CACHE=Path(tempfile.gettempdir())/'folio-fonts-v15'
_coverage_cache=OrderedDict()
_prepared_fonts=OrderedDict()
MAX_CACHED_CODEPOINTS=262144

def prepared_font(blob, mapping=None):
    """Reuse only an exact, previously published conversion in this worker.

    The input includes any repaired PDF advances. The same embedded program
    can have a different ToUnicode / CID mapping on each page. Cache only
    digests and sizes, never a reader, page, font program or mutable cmap.
    """
    from browser_fonts import opentype
    source=hashlib.sha256(blob).digest()
    cmap=None if mapping is None else hashlib.sha256(
        b''.join(struct.pack('>II',cp,gid) for cp,gid in sorted(mapping.items()))).digest()
    identity=(source,cmap)
    previous=_prepared_fonts.get(identity)
    if previous:
        digest,size=previous
        path=CACHE/(digest[:32]+'.ttf')
        try:
            if path.stat().st_size==size:
                converted=path.read_bytes()
                if hashlib.sha256(converted).hexdigest()==digest:
                    _prepared_fonts.move_to_end(identity)
                    return converted
        except OSError:
            pass
    if mapping is not None:
        if blob[:1]==b'\x01':
            blob=opentype(blob,mapping)
        blob,_=unicode_cmap(blob,mapping)
    # unicode_cmap already normalized TrueType. CFF may additionally require
    # CID FontMatrix repair in opentype().
    converted=blob if mapping is not None and blob[:4]==b'\0\1\0\0' else opentype(blob)
    _prepared_fonts[identity]=(hashlib.sha256(converted).hexdigest(),len(converted))
    _prepared_fonts.move_to_end(identity)
    if len(_prepared_fonts)>128:
        _prepared_fonts.popitem(last=False)
    return converted

def populated_coverage(blob, coverage):
    """Subset fonts can retain cmap entries for emptied, zero-advance glyphs."""
    requested=frozenset(coverage);key=(hashlib.sha256(blob).digest(),requested)
    cached=_coverage_cache.pop(key,None)
    if cached is not None:
        _coverage_cache[key]=cached
        return set(cached)
    result=_populated_coverage(blob,requested)
    # Keep only fingerprints and Unicode sets, never source font programs.
    # A changed embedded program or requested cmap cannot reuse an old result.
    if len(requested)<=MAX_CACHED_CODEPOINTS:
        _coverage_cache[key]=frozenset(result)
        while len(_coverage_cache)>32 or sum(len(k[1]) for k in _coverage_cache)>MAX_CACHED_CODEPOINTS:
            _coverage_cache.popitem(last=False)
    return set(result)

def _populated_coverage(blob, coverage):
    from fontTools.ttLib import TTFont
    import unicodedata
    font=TTFont(io.BytesIO(blob),lazy=True)
    try:
        if 'CFF ' in font or 'CFF2' in font:
            # Several subsetters retain every cmap and hmtx entry, replacing
            # the unused Type 2 CharStrings with just endchar. A positive
            # advance and a valid glyph index do not mean there is any ink.
            table='CFF ' if 'CFF ' in font else 'CFF2'
            programs=font[table].cff.topDictIndex[0].CharStrings
            cmap=font.getBestCmap() or {}
            result=set()
            for cp in coverage:
                name=cmap.get(cp)
                if not name or name=='.notdef' or name not in programs:continue
                if unicodedata.category(chr(cp))[0] in ('M','Z','C'):
                    result.add(cp);continue
                data=programs[name].bytecode
                if not data or data==b'\x0e':continue
                # An optional width followed by endchar is also empty. Do
                # not reject short callsubr/callgsubr-based glyph programs.
                if table=='CFF ' and data[-1]==14:
                    a=data[0]
                    width_size=1 if 32<=a<=246 else 2 if 247<=a<=254 else 3 if a==28 else 5 if a==255 else 0
                    if len(data)==width_size+1:continue
                result.add(cp)
            return result
        if 'glyf' not in font or 'hmtx' not in font:return coverage
        # Only the contour count and advance decide whether a subset glyph was
        # emptied. Reading their indexed headers avoids constructing tens of
        # thousands of Python Glyph objects or decoding outline coordinates.
        count=font['maxp'].numGlyphs
        order=['.notdef']+['glyph%05d'%i for i in range(1,count)]
        font.setGlyphOrder(order);cmap=font.getBestCmap() or {}
        locations=font['loca'].locations;glyf=font.reader['glyf'];hmtx=font.reader['hmtx'];metric_count=font['hhea'].numberOfHMetrics
        if not 1<=metric_count<=count:raise ValueError('字体字宽数量不一致')
        gids={name:i for i,name in enumerate(order)};result=set()
        for cp in coverage:
            name=cmap.get(cp)
            if name is None:continue
            if unicodedata.category(chr(cp))[0] in ('M','Z','C'):result.add(cp);continue
            gid=gids[name];a,b=locations[gid:gid+2]
            if not 0<=a<=b<=len(glyf):raise ValueError('字体字形范围无效')
            width=struct.unpack_from('>H',hmtx,min(gid,metric_count-1)*4)[0]
            if width and b-a>=10 and struct.unpack_from('>h',glyf,a)[0]!=0:result.add(cp)
        return result
    finally:font.close()

def unicode_cmap(blob,mapping):
    # sfnt directory rebuild; cmap format 12 works for BMP and supplementary Unicode.
    # Legacy Apple TrueType programs use ``true``. It has the same sfnt
    # directory and glyph tables, and normalize converts its signature for OTS.
    # Keep one supported-format definition instead of rejecting valid textbook
    # subsets before the existing normalizer gets a chance to process them.
    from font_sfnt import tables as read_tables, build, normalize, MAGIC
    if blob[:4] not in MAGIC:raise ValueError('Unsupported embedded font')
    tables=read_tables(blob)
    glyph_count=struct.unpack_from('>H',tables[b'maxp'],4)[0]
    pairs=sorted((u,g) for u,g in mapping.items() if 0<g<glyph_count and 0<=u<=0x10ffff)
    groups=[]
    for u,g in pairs:
        if groups and u==groups[-1][1]+1 and g==groups[-1][2]+u-groups[-1][0]:groups[-1][1]=u
        else:groups.append([u,u,g])
    sub=struct.pack('>HHIII',12,0,16+12*len(groups),0,len(groups))+b''.join(struct.pack('>III',*g) for g in groups)
    tables[b'cmap']=struct.pack('>HHHHI',0,1,3,10,12)+sub
    return normalize(build(blob[:4],tables)),set(u for u,g in pairs)

def cff_cids(blob, generated_identity=False):
    """CID-keyed CFF charset defines CID -> GID; CID is not a glyph index."""
    from fontTools.ttLib import TTFont
    if blob[:4]==b'OTTO':
        font=TTFont(io.BytesIO(blob),lazy=True);top=font['CFF '].cff.topDictIndex[0]
    elif blob[:1]==b'\x01':
        from browser_fonts import read_cff
        font=None;_,top=read_cff(blob)
    else:raise ValueError('此 CID CFF 封装暂不支持，请明确选择替代字体')
    try:
        if not hasattr(top,'ROS'):
            # Our MuPDF writer emits name-keyed CFF with explicit GID codes.
            # Never infer this for arbitrary imported CID fonts.
            if generated_identity:return {gid:gid for gid in range(len(top.charset))}
            raise ValueError('CID 字体缺少字符集合映射')
        mapping={0:0}
        for gid,name in enumerate(top.charset):
            if name.startswith('cid') and name[3:].isdigit():mapping[int(name[3:])]=gid
        return mapping
    finally:
        if font is not None:font.close()

def load_font(key):
    if not isinstance(key,str) or not re.fullmatch('[0-9a-f]{32}',key):return None
    from font_cache import sharing_violation
    for attempt in range(7):
        try:
            path=CACHE/(key+'.json')
            return _load_font(key,path.stat().st_mtime_ns)
        except OSError as error:
            # Atomic replacement on Windows can briefly deny read-open. Only
            # that sharing condition is retried; absent files stay unavailable.
            if not sharing_violation(error) or attempt==6:return None
            import time
            time.sleep(.002*2**attempt)
        except ValueError:return None

@lru_cache(maxsize=96)
def _load_font(key,stamp):
    from font_cache import read_cache_bytes
    info=json.loads(read_cache_bytes(CACHE/(key+'.json')))
    info['path']=str(CACHE/(key+'.ttf'));info['coverage']=frozenset(info['coverage'])
    # A previous release may already have cached visible zero-advance glyphs.
    # Revalidate old metadata on first use, including old keys retained by a
    # draft. Re-inspection repairs trustworthy PDF metrics to a new content key.
    if info.get('coverageVersion')!=3:
        info['coverage']=frozenset(populated_coverage(read_cache_bytes(Path(info['path'])),info['coverage']))
    return info

def descriptor_program(font):
    """Find an embedded program when there is no font dictionary xref.

    A resource dictionary may contain a direct font dictionary. The font
    program is still a stream in the descriptor (of the descendant for
    Type 0). Never substitute the stream xref for a font dictionary xref.
    """
    if font.get('/Subtype')=='/Type0':
        font=font['/DescendantFonts'][0].get_object()
    descriptor=font.get('/FontDescriptor')
    if not descriptor:return None,None
    descriptor=descriptor.get_object()
    entries=[key for key in ('/FontFile','/FontFile2','/FontFile3') if key in descriptor]
    if len(entries)!=1:return None,None
    key=entries[0]
    stream=descriptor[key]
    if not hasattr(stream,'get_data'):return None,None
    if key=='/FontFile3':
        ext={'/Type1C':'cff','/CIDFontType0C':'cff','/OpenType':'otf'}.get(stream.get('/Subtype'))
        if not ext:return None,None
    else:ext='pfa' if key=='/FontFile' else 'ttf'
    data=stream.get_data()
    if not data:return None,None
    return ext,data

def inspect_fonts(data,page_number,objects,mapped,stream,*,source_page=None,page_height=None):
    import fitz
    from pypdf import PdfReader
    try:from pypdf._cmap import _parse_to_unicode as parse_unicode
    except ImportError:from pypdf._cmap import parse_to_unicode as parse_unicode
    from generated_cmaps import parse_unicode as checked_unicode
    original_parser=parse_unicode
    shared_maps={};shared_categories={}
    def parse_unicode(font):
        cmap=font.get('/ToUnicode')
        if font.get('/Subtype')=='/Type0' and hasattr(cmap,'idnum') and hasattr(cmap.get_object(),'get_data'):
            key=(cmap.idnum,cmap.generation)
            if key not in shared_maps:
                shared_maps[key]=checked_unicode(font,original_parser)
            return shared_maps[key]
        return checked_unicode(font,original_parser)
    # Font extraction uses the original object numbers in data. Reuse only a
    # page from that reader, never a writer clone with renumbered resources.
    page=source_page if source_page is not None else PdfReader(io.BytesIO(data)).pages[page_number-1]
    fonts=page['/Resources'].get('/Font',{});fonts=fonts.get_object() if hasattr(fonts,'get_object') else fonts
    available={};CACHE.mkdir(parents=True,exist_ok=True)
    type3_groups={};restored_type3={};inferred={};delimiters={};cid_labels={}
    review_faces={};variants={};variant_budget=[32*1024*1024, 32]
    def type3_identity(f):
        descriptor=f.get('/FontDescriptor',{});descriptor=descriptor.get_object() if hasattr(descriptor,'get_object') else descriptor
        if not descriptor.get('/FontName'):return ('anonymous',id(f))
        return (str(descriptor.get('/FontName','')),str(f.get('/FontMatrix')),str(descriptor.get('/FontWeight','')),str(descriptor.get('/ItalicAngle','')))
    for ref in fonts.values():
        f=ref.get_object()
        if f.get('/Subtype')=='/Type3':type3_groups.setdefault(type3_identity(f),[]).append(f)
    with fitz.open(stream=data,filetype='pdf') as doc:
        for resource,ref in fonts.items():
            f=ref.get_object();descriptor=f.get('/FontDescriptor',{});descriptor=descriptor.get_object() if hasattr(descriptor,'get_object') else descriptor
            name=str(f.get('/BaseFont',descriptor.get('/FontName','/Unknown'))).removeprefix('/');key=None;reason='原字体未嵌入；可选择本机或替代字体'
            embedded=None;intrinsic_style=None;ext=None;mapping=None;bitmap=False
            duplicates={};sparse=False;simple_gids={}
            try:
                if hasattr(ref,'idnum'):
                    _,ext,_,embedded=doc.extract_font(ref.idnum)
            except (ValueError,RuntimeError,AttributeError):pass
            try:
                if not embedded and f.get('/Subtype') in ('/Type0','/TrueType','/Type1'):
                    ext,embedded=descriptor_program(f)
                if embedded:reason='原字体已嵌入，但此字体格式或字符映射暂不支持'
                if f.get('/Subtype')=='/Type3':
                    from type3_restore import restore
                    identity=type3_identity(f)
                    if identity not in restored_type3:
                        try:restored_type3[identity]=restore(f,type3_groups[identity])
                        except ValueError:restored_type3[identity]=None
                    blob,coverage=restored_type3[identity] or restore(f);embedded=blob
                elif f.get('/Subtype') in ('/TrueType','/Type1'):
                    blob=embedded
                    if not blob:
                        aliases={'Helvetica':'helv','Helvetica-Bold':'hebo','Helvetica-Oblique':'heit','Helvetica-BoldOblique':'hebi','Times-Roman':'tiro','Times-Bold':'tibo','Times-Italic':'tiit','Times-BoldItalic':'tibi','Courier':'cour','Courier-Bold':'cobo','Courier-Oblique':'coit','Courier-BoldOblique':'cobi'}
                        if name not in aliases:raise ValueError(reason)
                        original=fitz.Font(aliases[name]);blob=original.buffer
                    original=fitz.Font(fontbuffer=blob);coverage=set(original.valid_codepoints())
                    if (ext=='cff' and f.get('/Subtype')=='/Type1' and
                            '/ToUnicode' not in f and '/Encoding' not in f):
                        from type1_restore import cff_symbols
                        mapping,hints=cff_symbols(blob,name,original,coverage)
                        if hints:
                            coverage=mapping.keys()
                            delimiters[str(resource)]=hints
                    elif (ext=='cff' and f.get('/Subtype')=='/Type1' and
                            f.get('/ToUnicode') and f.get('/Encoding')):
                        from indexed_outlines import declared
                        mapping=declared(f,blob,parse_unicode)
                        if mapping:coverage=mapping.keys()
                    elif ext in ('pfa','pfb'):
                        from type1_restore import restore_type1
                        cmap,_=parse_unicode(f) if f.get('/ToUnicode') else (None,None)
                        descriptor=f.get('/FontDescriptor',{}).get_object()
                        program=descriptor.get('/FontFile')
                        program=program.get_object() if program else {}
                        segments=tuple(int(program.get(k,-1)) for k in ('/Length1','/Length2','/Length3'))
                        hints={};resolved={}
                        blob,coverage=restore_type1(blob,cmap,name,segments,f.get('/Encoding'),
                                                    code_gids=simple_gids,code_hints=hints,code_map=resolved)
                        if hints:
                            cmap=resolved
                            delimiters[str(resource)]=hints
                        if cmap and simple_gids:
                            from ligatures import mapped_scalar
                            # TeX extension fonts can contain several sizes of
                            # the same symbol. Keep the exact source code's GID.
                            by_scalar={}
                            for code,gid in simple_gids.items():
                                cp=ord(mapped_scalar(cmap[chr(code)]))
                                by_scalar.setdefault(cp,set()).add(gid)
                            duplicates={cp:g for cp,g in by_scalar.items() if len(g)>1}
                            if duplicates:
                                cids,raw=simple_gids,None
                    if (embedded and f.get('/Subtype')=='/TrueType' and f.get('/ToUnicode')
                            and f.get('/Encoding') is None and int(descriptor.get('/Flags',0)) & 4):
                        from symbolic_text import declared_symbolic_map
                        cmap,_=parse_unicode(f)
                        mapping=declared_symbolic_map(f,descriptor,embedded,cmap)
                        if mapping:
                            coverage=mapping.keys()
                    if not coverage:
                        if embedded and f.get('/Subtype')=='/TrueType':
                            from symbolic_text import recover
                            matched=recover(f,descriptor,embedded,name)
                            if matched:inferred[str(resource)]=matched
                        raise ValueError('原字体 Unicode 映射不完整，需要选择可用字体')
                else:
                    if f.get('/Subtype')!='/Type0' or f.get('/Encoding') not in ('/Identity-H','/Identity-V'):raise ValueError(reason)
                    cid=f['/DescendantFonts'][0].get_object()
                    if cid.get('/Subtype') not in ('/CIDFontType2','/CIDFontType0'):raise ValueError(reason)
                    blob=embedded
                    if not blob:raise ValueError(reason)
                    cmap,_=parse_unicode(f)
                    if str(f.get('/ToUnicode')) in ('/Identity-H','/Identity-V'):
                        # Named Identity ToUnicode maps two-byte codes to the
                        # same Unicode scalar, independently of CIDToGIDMap.
                        cmap={chr(cp):chr(cp) for cp in range(65536) if not 0xd800<=cp<=0xdfff}
                    gid_map=cid.get('/CIDToGIDMap','/Identity')
                    if hasattr(gid_map,'get_object'):gid_map=gid_map.get_object()
                    raw=gid_map.get_data() if hasattr(gid_map,'get_data') else None
                    mapping={};cids=cff_cids(blob, f.get('/FolioGIDEncoding')=='/Identity') if cid.get('/Subtype')=='/CIDFontType0' else None
                    if not cmap and cids is not None:
                        info=cid.get('/CIDSystemInfo',{});info=info.get_object() if hasattr(info,'get_object') else info
                        registry=str(info.get('/Registry',''));ordering=str(info.get('/Ordering',''))
                        if registry=='Adobe' and ordering in ('GB1','CNS1','Japan1','Korea1'):
                            predefined=fitz.mupdf.pdf_load_system_cmap(f'Adobe-{ordering}-UCS2')
                            cmap={chr(code):chr(cp) for code in cids if code<=65535
                                for cp in [fitz.mupdf.pdf_lookup_cmap(predefined,code)] if 0<cp<=0x10ffff and not 0xd800<=cp<=0xdfff}
                        elif registry=='Adobe' and ordering=='Identity':
                            from cid_outline_text import recover
                            labels=recover(f,blob,name)
                            if labels:
                                cmap=cid_labels[str(resource)]=labels
                    from ligatures import mapped_scalar
                    codes=cmap
                    if (cids is None and gid_map=='/Identity' and f.get('/FolioGIDEncoding')=='/Identity'
                            and f.get('/Encoding')=='/Identity-H' and hasattr(f.get('/ToUnicode'),'idnum')):
                        from font_metrics import sparse_identity_map
                        codes=sparse_identity_map(blob,cmap,shared_categories)
                        sparse=codes is not cmap
                    for code,char in codes.items():
                        if not isinstance(code,str) or len(code)!=1 or not isinstance(char,str):continue
                        char=mapped_scalar(char)
                        if len(char)!=1:continue
                        n=ord(code)
                        if cids is not None:g=cids.get(n,0)
                        else:g=int.from_bytes(raw[2*n:2*n+2],'big') if raw is not None else n
                        if not g:continue
                        cp=ord(char)
                        if cp in mapping and mapping[cp]!=g:
                            duplicates.setdefault(cp,{mapping[cp]}).add(g)
                            mapping[cp]=min(mapping[cp],g)
                        else:mapping[cp]=g
                    if not mapping:raise ValueError(reason)
                    if cid.get('/Subtype')=='/CIDFontType2':
                        from font_metrics import restore_cid_advances
                        blob=restore_cid_advances(blob,cid,mapping,raw)
                    coverage=mapping.keys()
                blob=prepared_font(blob,mapping)
                # Coverage must agree with the normalized font, not merely the
                # original PDF decoder. Never advertise a .notdef as a glyph.
                face=fitz.Font(fontbuffer=blob)
                intrinsic_style=face.flags
                if sparse:
                    from font_metrics import identity_coverage
                    coverage=identity_coverage(blob,mapping,face)
                else:
                    coverage=populated_coverage(blob,{cp for cp in coverage if face.has_glyph(cp)})
                if not coverage:raise ValueError('原字体 Unicode 映射不完整')
                key=hashlib.sha256(blob).hexdigest()[:32]
                from browser_fonts import BROWSER_READY_VERSION
                info={'name':name,'coverage':sorted(coverage),'coverageVersion':3,'browserReadyVersion':BROWSER_READY_VERSION}
                from font_cache import publish_font
                publish_font(CACHE,key,blob,info)
                if not duplicates and f.get('/FolioGIDEncoding')=='/Identity':
                    from subset_source import recover
                    key=recover(f,embedded,face,coverage,key)
                if duplicates:
                    from cid_variants import CIDVariants
                    if simple_gids:
                        mapping={cp:face.has_glyph(cp) for cp in coverage}
                        duplicates={cp:g for cp,g in duplicates.items() if mapping.get(cp) in g}
                    variants[str(resource)]=CIDVariants(blob,name,mapping,cmap,duplicates,cids,raw,key,
                                                        single_byte=bool(simple_gids))
                reason=''
            except Exception as e:
                # Recovery is per font. A malformed Type1/CFF must not hide every
                # editable object on an otherwise readable page.
                key=None;reason=type(e).__name__+': '+(str(e) or reason)
                if embedded and f.get('/Subtype')=='/Type1' and '/ToUnicode' not in f:
                    # Numbered Type 1 glyphs have shapes but no semantics.
                    # Carry only verified source slots into OCR review.
                    try:
                        from indexed_outlines import capture
                        face=capture(f,embedded,ext,name)
                        if face:review_faces[str(resource)]=face
                    except Exception:
                        # A failed optional conversion must not mask the
                        # existing missing-font warning or block inspection.
                        pass
                if isinstance(e,BitmapGlyphError) and not f.get('/ToUnicode'):
                    # Numbered masks (/a0, /a1, …) are glyph IDs, not Latin text.
                    procs=f.get('/CharProcs',{}).get_object()
                    bitmap=bool(procs) and all(k=='/.notdef' or re.fullmatch(r'/[a-zA-Z]*\d+',str(k)) for k in procs)
            from vertical_text import vertical_font
            meta={'fontKey':key,'fontName':name.split('+')[-1],'fontFallback':reason,'fontSubset':bool(re.match(r'^[A-Z]{6}\+',name)),
                  'writingMode':'vertical-rl' if vertical_font(f) else 'horizontal-tb', 'fontOriginalName':name, 'fontResolution':'embedded' if key else 'unresolved',
                  'fontEmbedded':bool(embedded),'fontBrowserReady':bool(key)}
            # Only missing streams permit name resolution. Broken embedded cmap is
            # a different failure and must not be silently relabelled as unembedded.
            if f.get('/Subtype')=='/Type3' and key:embedded=True
            if bitmap:
                meta.update(bitmapText=True,fontEmbedded=True,fontFallback='位图字形，识别后可编辑')
                embedded=True
            if not embedded:
                if key:meta['fontResolution']='standard'
                else:
                    from font_resolver import resolve_name
                    resolved=resolve_name(name)
                    if resolved:meta.update(resolved)
            # PDFium may infer weight from StemV even when the source descriptor
            # explicitly says Regular (e.g. JhengHei 400 with StemV 181).
            descendants=f.get('/DescendantFonts')
            face=descendants[0].get_object() if descendants else f
            descriptor=face.get('/FontDescriptor',{})
            descriptor=descriptor.get_object() if hasattr(descriptor,'get_object') else descriptor
            weight=descriptor.get('/FontWeight')
            if isinstance(weight,(int,float)) and 1<=weight<=1000:meta['fontBold']=weight>=600
            elif key and intrinsic_style is not None:
                # MuPDF-generated subsets omit FontWeight and use a generic
                # StemV. PDFium then reports even a real bold face as regular.
                # Keep explicit PDF weights authoritative; otherwise use the
                # successfully decoded font program, never its display name.
                meta['fontBold']=bool(intrinsic_style.get('bold'))
            if key and intrinsic_style is not None and intrinsic_style.get('italic'):
                meta['fontItalic']=True
            available[str(resource)]=meta
    state={'font':None,'charSpacing':0,'wordSpacing':0,'horizontalScale':100,'rise':0};stack=[];states={}
    vertical_cache={}
    for i,(args,op) in enumerate(stream.operations):
        if op==b'q':stack.append(state.copy())
        elif op==b'Q':state=stack.pop() if stack else state
        elif op==b'Tf':state['font']=str(args[0])
        elif op==b'Tc':state['charSpacing']=float(args[0])
        elif op==b'Tw':state['wordSpacing']=float(args[0])
        elif op==b'Tz':state['horizontalScale']=float(args[0])
        elif op==b'Ts':state['rise']=float(args[0])
        if op in (b'Tj',b'TJ',b"'",b'"'):
            if op==b'"':state.update(wordSpacing=float(args[0]),charSpacing=float(args[1]))
            states[i]=state.copy()
    for o,m in zip(objects,mapped or []):
        if o['type']!='text':continue
        st=states.get(m['at'],{});meta=available.get(st.get('font'),{})
        factor=math.hypot(o['matrix'][0],o['matrix'][1])
        o.update(meta)
        if meta.get('writingMode')=='vertical-rl':
            from vertical_text import inspect_column
            inspect_column(fonts[st['font']],o,m,stream,st,page_height,vertical_cache)
        if st.get('font') in review_faces:
            from indexed_outlines import attach
            attach(o,m,stream.operations[m['at']],review_faces[st['font']])
        if st.get('font') in delimiters:
            from type1_restore import suggest_delimiter
            suggest_delimiter(o,m,stream.operations[m['at']],delimiters[st['font']])
        if st.get('font') in cid_labels:
            from cid_outline_text import suggest
            suggest(o,m,stream.operations[m['at']],cid_labels[st['font']])
        if st.get('font') in variants:
            try:
                variants[st['font']].assign(o,stream.operations[m['at']],variant_budget)
            except (OSError,ValueError,TypeError,KeyError,IndexError,RuntimeError,UnicodeError):
                o['fontVariantWarning']=True
        if 'fontBold' in meta:o['bold']=meta['fontBold'] or o.get('renderMode')==2
        if 'fontItalic' in meta:o['italic']=meta['fontItalic'] or o.get('syntheticItalic',False)
        if st.get('font') in inferred:
            from symbolic_text import suggest
            suggest(o,m,stream.operations[m['at']],inferred[st['font']],page_height)
        o['charSpacing']=st.get('charSpacing',0)*factor;o['wordSpacing']=st.get('wordSpacing',0)*factor
        o['horizontalScale']=st.get('horizontalScale',100)
    return available

_spacing_cache = OrderedDict()
MAX_SPACING_BYTES = 32 * 1024**2

def spaced_font(path,spacing,word,size):
    # Without tracking, the font program is independent of the point size.
    # A count-only LRU used to keep up to 96 copies of a large CJK face.
    if abs(spacing)+abs(word)<.00001:
        spacing=word=0
        size=1
    key=(path,spacing,word,size)
    if key in _spacing_cache:
        _spacing_cache.move_to_end(key)
        return _spacing_cache[key]
    data=_build_spaced_font(*key)
    if len(data)<=MAX_SPACING_BYTES:
        _spacing_cache[key]=data
        while len(_spacing_cache)>96 or sum(map(len,_spacing_cache.values()))>MAX_SPACING_BYTES:
            _spacing_cache.popitem(last=False)
    return data


@lru_cache(maxsize=1)
def _space_face():
    """Subset the bundled face once for runs containing only word spaces."""
    from fontTools import subset
    from fontTools.ttLib import TTFont
    options=subset.Options()
    options.drop_tables+=['FFTM']
    options.layout_features=[]
    sub=subset.Subsetter(options=options)
    sub.populate(unicodes=[32,160])
    with TTFont(Path(__file__).parent/'fonts'/'DejaVuSans.ttf',recalcTimestamp=False) as font:
        sub.subset(font)
        stream=io.BytesIO()
        font.save(stream)
        return stream.getvalue()


@lru_cache(maxsize=64)
def spaced_separator(spacing,word,size):
    return _adjust_advances(_space_face(),spacing,word,size)


def _build_spaced_font(path,spacing,word,size):
    """Story ignores CSS letter-spacing. Adjust font advances before layout, not pixels after it."""
    return _adjust_advances(Path(path).read_bytes(),spacing,word,size)


def _adjust_advances(blob,spacing,word,size):
    import fitz
    if abs(spacing)+abs(word)<.00001:return blob
    if blob[:4] not in (b'\0\1\0\0',b'OTTO'):return blob
    n=struct.unpack_from('>H',blob,4)[0];tables={}
    for i in range(n):
        tag,_,offset,length=struct.unpack_from('>4sIII',blob,12+16*i);tables[tag]=blob[offset:offset+length]
    units=struct.unpack_from('>H',tables[b'head'],18)[0];count=struct.unpack_from('>H',tables[b'maxp'],4)[0]
    metrics=struct.unpack_from('>H',tables[b'hhea'],34)[0];old=tables[b'hmtx'];delta=spacing/size*units
    space=fitz.Font(fontbuffer=blob).has_glyph(32);new=[];last=0
    for i in range(count):
        if i<metrics:advance,bearing=struct.unpack_from('>Hh',old,i*4);last=advance
        else:advance=last;bearing=struct.unpack_from('>h',old,metrics*4+(i-metrics)*2)[0]
        # Retain zero advances for combining marks; word spacing applies only to U+0020.
        advance=max(0,min(65535,round(advance+(delta if advance else 0)+(word/size*units if i==space else 0))))
        new.append(struct.pack('>Hh',advance,bearing))
    tables[b'hmtx']=b''.join(new);tables[b'hhea']=tables[b'hhea'][:34]+struct.pack('>H',count)+tables[b'hhea'][36:]
    from font_sfnt import normalize,build
    return normalize(build(blob[:4],tables))
