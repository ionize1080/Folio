"""Dense edit layers, shared CID data, CFF geometry and table hit tests."""
import base64
import io
import json
from pathlib import Path
import random
import subprocess
import sys
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]
sys.path[:0]=[str(ROOT/'native'),str(ROOT/'native/vendor'),str(ROOT/'tests')]
import fitz
import pikepdf as p
from pypdf import PdfReader
from pypdf.generic import ArrayObject, FloatObject, NumberObject, NameObject
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.t2CharStringPen import T2CharStringPen
from fontTools.ttLib import TTFont
from browser_fonts import opentype
from content import _width_identity, actual_ligature, omitted_owned_glyph
from font_sfnt import tables
from inspection_source import inspection_source
from p8_helpers import models, save, pixels
from table_geometry import _text_boxes


def save_bytes(doc):
    buf=io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def raw_cff():
    names=['.notdef','A','B','space']
    widths=[480,653,415,728]
    chars={}
    for i,name in enumerate(names):
        pen=T2CharStringPen(widths[i],None)
        if name=='A':
            pen.moveTo((-50,-58))
            pen.curveTo((-162,337),(275,1107),(737,625))
            pen.lineTo((87,30))
            pen.closePath()
        elif name=='B':
            pen.moveTo((31,33))
            pen.curveTo((600,-380),(610,875),(59,581))
            pen.closePath()
        chars[name]=pen.getCharString()
    f=FontBuilder(1000,isTTF=False)
    f.setupGlyphOrder(names)
    f.setupCharacterMap({32:'space',65:'A',66:'B'})
    f.setupHorizontalMetrics({k:(width,0) for k,width in zip(names,widths)})
    f.setupHorizontalHeader(ascent=800,descent=-200)
    f.setupNameTable({'familyName':'Folio QA','styleName':'Regular','fullName':'Folio QA','psName':'FolioQA'})
    f.setupOS2(sTypoAscender=800,sTypoDescender=-200,usWinAscent=800,usWinDescent=200)
    f.setupPost()
    f.setupCFF('FolioQA',{'FullName':'Folio QA','FamilyName':'Folio QA','Weight':'Regular'},chars,{})
    out=io.BytesIO()
    f.save(out)
    return tables(out.getvalue())[b'CFF ']


def cid_wrapper(matrix,subr=False):
    from fontTools.cffLib import FDArrayIndex,FDSelect,FontDict
    font=TTFont(io.BytesIO(opentype(raw_cff(),{65:1,66:2,32:3})),recalcTimestamp=False)
    top=font['CFF '].cff.topDictIndex[0]
    order=font.getGlyphOrder()
    names={s:('.notdef' if i==0 else 'cid%05d'%i) for i,s in enumerate(order)}
    top.CharStrings.charStrings={names[s]:idx for s,idx in top.CharStrings.charStrings.items()}
    top.charset=[names[s] for s in order]
    top.ROS=('Adobe','Identity',0)
    top.CIDCount=len(order)
    top.FDArray=FDArrayIndex()
    fd=FontDict()
    fd.Private=top.Private
    if subr:
        from fontTools.cffLib import SubrsIndex
        from fontTools.misc.psCharStrings import T2CharString
        glyph=top.CharStrings['cid00002']
        glyph.decompile()
        at=glyph.program.index('rmoveto')
        # The operands of rmoveto are on the caller's stack. Rewriting
        # subroutines independently can discard a perfectly valid outline.
        fd.Private.Subrs=SubrsIndex()
        fd.Private.Subrs.append(T2CharString(program=['rmoveto','return'],private=fd.Private))
        glyph.program[at:at+1]=[-107,'callsubr']
    fd.FontMatrix=matrix
    top.FDArray.append(fd)
    del top.Private
    top.FDSelect=FDSelect(format=3)
    top.FDSelect.gidArray=[0]*len(order)
    # Arm the CFF compiler with the CID names without renaming the sfnt cmap.
    from types import SimpleNamespace
    out=io.BytesIO()
    font['CFF '].cff.compile(out,SimpleNamespace(recalcBBoxes=False,getGlyphOrder=lambda:top.charset))
    from font_sfnt import build
    original=opentype(raw_cff(),{65:1,66:2,32:3})
    parts=tables(original)
    parts[b'CFF ']=out.getvalue()
    return build(original[:4],parts)


def ligature_fragment():
    """One Identity-H glyph that is reachable only through an OpenType ligature."""
    from fontTools.feaLib.builder import addOpenTypeFeaturesFromString
    from fontTools.pens.ttGlyphPen import TTGlyphPen
    glyphs={}
    for i,name in enumerate(['.notdef','virama','ya','joined']):
        pen=TTGlyphPen(None)
        if i:
            pen.moveTo((30,0))
            pen.lineTo((380,0))
            pen.lineTo((380,160*i))
            pen.closePath()
        glyphs[name]=pen.glyph()
    f=FontBuilder(1000,isTTF=True)
    f.setupGlyphOrder(list(glyphs))
    f.setupCharacterMap({0x9cd:'virama',0x9af:'ya'})
    f.setupGlyf(glyphs)
    f.setupHorizontalMetrics({name:(500,30) for name in glyphs})
    f.setupHorizontalHeader(ascent=800,descent=-200)
    f.setupOS2(sTypoAscender=800,sTypoDescender=-200,usWinAscent=800,usWinDescent=200)
    f.setupNameTable({'familyName':'FolioGSUB','styleName':'Regular','psName':'FolioGSUB'})
    f.setupPost()
    addOpenTypeFeaturesFromString(f.font,'feature liga { sub virama ya by joined; } liga;')
    out=io.BytesIO()
    f.save(out)
    with fitz.open() as doc:
        page=doc.new_page(width=120,height=80)
        page.insert_font(fontname='FQA',fontbuffer=out.getvalue())
        ref=doc.get_new_xref()
        doc.update_object(ref,'<<>>')
        doc.update_stream(ref,b'BT /FQA 18 Tf 20 40 Td <0003> Tj ET')
        page.set_contents(ref)
        return doc.tobytes()


def dense_forms():
    with p.Pdf.new() as doc:
        page=doc.add_blank_page(page_size=(600,720))
        font=doc.make_indirect(p.Dictionary(Type=p.Name.Font,Subtype=p.Name.Type1,BaseFont=p.Name.Courier))
        resources=p.Dictionary(Font=p.Dictionary(F=font))
        page.obj.Resources=p.Dictionary(XObject=p.Dictionary())
        commands=[]
        for i in range(270):
            text='A%03d'%i
            layer=doc.make_stream(('/FolioParagraph << /FolioText (%s) >> BDC '
                'BT /F 11 Tf 0 12 Td (%s) Tj ET EMC'%(text,text)).encode())
            layer.Type=p.Name.XObject
            layer.Subtype=p.Name.Form
            layer.BBox=p.Array([0,0,50,32])
            layer.FolioLayerKind=p.Name.Content
            layer.FolioLayerVersion=2
            layer.Resources=resources
            page.obj.Resources.XObject['/FolioEdit%d'%i]=layer
            commands.append('q 1 0 0 1 %d %d cm /FolioEdit%d Do Q'%(8+59*(i%10),8+25*(i//10),i))
        page.obj.Contents=doc.make_stream('\n'.join(commands).encode())
        return save_bytes(doc)


class EditorResources(unittest.TestCase):
    def test_symbolic_mac_and_windows_byte_maps_with_explicit_unicode(self):
        from fontTools.ttLib.tables._c_m_a_p import CmapSubtable
        from symbolic_text import declared_symbolic_map
        from font_match import load_font
        with TTFont(ROOT/'native/fonts/DejaVuSans.ttf',recalcTimestamp=False) as face:
            text="document"
            chars=face.getBestCmap()
            mac=CmapSubtable.newSubtable(0)
            mac.language=mac.platEncID=0
            mac.platformID=1
            mac.cmap={j:chars[ord(ch)] for j,ch in enumerate(text,1)}
            cmap={-1:1,**{chr(j):ch for j,ch in enumerate(text,1)}}
            widths=[0]+[int(face["hmtx"][name][0]*1000/face["head"].unitsPerEm) for name in mac.cmap.values()]
            f={"/FirstChar":0,"/LastChar":len(text),"/Widths":widths}
            glyphs={ord(ch):face.getGlyphID(chars[ord(ch)]) for ch in text}
            def save_font(tables):
                face["cmap"].tables=tables
                buf=io.BytesIO()
                face.save(buf)
                return buf.getvalue()
            def lookup(data,font=f,flags=4):
                return declared_symbolic_map(font,{"/Flags":flags},data,cmap)
            blob=save_font([mac])
            self.assertEqual(lookup(blob),glyphs)
            self.assertIsNone(lookup(blob,flags=32))
            self.assertIsNone(lookup(blob,{**f,"/Encoding":"/WinAnsiEncoding"}))
            self.assertIsNone(lookup(blob,{**f,"/Widths":[0,1,*widths[2:]]}))
            windows=CmapSubtable.newSubtable(4)
            windows.language=windows.platEncID=0
            windows.platformID=3
            for base in (0,0xf000,0xf100,0xf200):
                windows.cmap={base+code:name for code,name in mac.cmap.items()}
                self.assertEqual(lookup(save_font([windows,mac])),glyphs)
            windows.cmap[0xf005]=mac.cmap[5]
            self.assertIsNone(lookup(save_font([windows,mac])))
        with p.Pdf.new() as pdf:
            page=pdf.add_blank_page(page_size=(360,110))
            name=p.Name("/ABCDEF+DejaVuSans")
            desc=pdf.make_indirect(p.Dictionary(Type=p.Name.FontDescriptor,FontName=name,Flags=4,
                Ascent=928,Descent=-236,CapHeight=729,ItalicAngle=0,StemV=80,
                FontBBox=p.Array([-1021,-462,1793,1232]),FontFile2=pdf.make_stream(blob)))
            mapping=b"\n".join(b"<%02x> <%04x>"%(j,ord(ch)) for j,ch in enumerate(text,1))
            to_unicode=pdf.make_stream(b"/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n"
                b"/CMapName /Test def /CMapType 2 def\n1 begincodespacerange\n<00> <FF>\nendcodespacerange\n"
                b"8 beginbfchar\n"+mapping+b"\nendbfchar\nendcmap\nend end")
            font=pdf.make_indirect(p.Dictionary(Type=p.Name.Font,Subtype=p.Name.TrueType,
                BaseFont=name,FontDescriptor=desc,FirstChar=0,LastChar=len(text),
                Widths=p.Array(widths),ToUnicode=to_unicode))
            page.obj.Resources=p.Dictionary(Font=p.Dictionary(F=font))
            page.obj.Contents=pdf.make_stream(b"BT /F 16 Tf 28 52 Td <0102030405060708> Tj ET")
            raw=save_bytes(pdf)
        result,entries=models(raw)
        self.assertEqual(entries[0]['text'],text)
        self.assertEqual(entries[0]['fontResolution'],'embedded')
        key=entries[0]["fontKey"]
        restored=fitz.Font(fontfile=str(load_font(key)["path"]))
        self.assertEqual({cp:restored.has_glyph(cp) for cp in glyphs},glyphs)
        self.assertFalse(result["objects"][0].get("outlineInferred"))

    def test_malformed_form_keeps_its_bytes_without_blocking_adjacent_edit(self):
        with p.Pdf.new() as doc:
            page=doc.add_blank_page(page_size=(360,140))
            font=doc.make_indirect(p.Dictionary(Type=p.Name.Font,Subtype=p.Name.Type1,BaseFont=p.Name.Courier))
            bad=b"[\xfc invalid object"
            form=doc.make_stream(bad)
            form.Type=p.Name.XObject
            form.Subtype=p.Name.Form
            form.BBox=p.Array([0,0,18,18])
            form.Resources=p.Dictionary()
            page.obj.Resources=p.Dictionary(XObject=p.Dictionary(Bad=form),Font=p.Dictionary(F=font))
            page.obj.Contents=doc.make_stream(b"q /Bad Do Q BT /F 14 Tf 25 70 Td (Type 2025) Tj ET")
            raw=save_bytes(doc)
        report,candidates=models(raw)
        original=next(m for m in candidates if m["text"]=="Type 2025")
        edited=save(raw,dict(original,text="Type 2026"))
        with p.open(io.BytesIO(edited)) as pdf:
            self.assertTrue(any(isinstance(s,p.Stream) and s.get('/Subtype')==p.Name.Form
                                and s.read_bytes()==bad for s in pdf.objects))
        self.assertTrue(any(m["text"]=="Type 2026" for m in models(edited)[1]))

    def test_flattened_tx_with_unterminated_clip_reopens_without_new_clipping(self):
        from form_compat import reopen
        with p.Pdf.new() as doc:
            page=doc.add_blank_page(page_size=(260,120))
            font=doc.make_indirect(p.Dictionary(Type=p.Name.Font,Subtype=p.Name.Type1,BaseFont=p.Name.Courier))
            prefix=b'q /Tx BMC q 25 1 56 18 re W '
            suffix=b'BT /F 12 Tf 0 g 2 5 Td (Hello 26) Tj ET Q EMC Q'
            form=doc.make_stream(prefix+suffix)
            form.Type=p.Name.XObject
            form.Subtype=p.Name.Form
            form.BBox=p.Array([0,0,125,24])
            form.Resources=p.Dictionary(Font=p.Dictionary(F=font))
            page.obj.Resources=p.Dictionary(XObject=p.Dictionary(Sample=form))
            page.obj.Contents=doc.make_stream(b'q 1 0 0 1 10 60 cm /Sample Do Q')
            raw=save_bytes(doc)
            form.write(prefix+b'n '+suffix)
            clipped=save_bytes(doc)
        view=reopen(raw,[1],edit_view=True)
        self.assertEqual(pixels(view),pixels(raw))
        self.assertNotEqual(pixels(view),pixels(clipped))
        self.assertEqual(pixels(reopen(clipped,[1],edit_view=True)),pixels(clipped))
        self.assertEqual([op for _,op in PdfReader(io.BytesIO(view)).pages[0].get_contents().operations].count(b'W'),1)
        for year in ('27','28'):
            _,paragraphs=models(raw)
            self.assertEqual(len(paragraphs),1)
            edit=paragraphs[0]
            self.assertTrue(edit['text'].startswith('Hello '))
            edit['text']='Hello '+year
            raw=save(raw,edit)
            self.assertEqual([m['text'] for m in models(raw)[1]],[edit['text']])

    def test_editor_layers_survive_open_tail_without_repairing_foreign_content(self):
        from form_compat import balanced, reopen
        for prefix,suffix,can_expand in (
            (b'q',b'',True),(b'/P << /MCID 12 >> BDC',b'',True),
            (b'Q',b'',False),(b'EMC',b'',False),(b'BT',b'',False),
            (b'10 10 m',b'50 50 l S',False)):
            with self.subTest(prefix=prefix),p.open(io.BytesIO(dense_forms())) as doc:
                page=doc.pages[0]
                layer=page.Resources.XObject.FolioEdit0
                foreign=doc.make_stream(b'BT /F 11 Tf (Keep) Tj ET')
                foreign.Type=p.Name.XObject
                foreign.Subtype=p.Name.Form
                foreign.BBox=layer.BBox
                foreign.Resources=layer.Resources
                page.obj.Resources.XObject=p.Dictionary(Original=foreign,FolioEdit0=layer)
                page.obj.Contents=doc.make_stream(prefix+b' /FolioEdit0 Do '+suffix+b' /Original Do')
                raw=save_bytes(doc)
                view=reopen(raw,[1],edit_view=True)
                ops=PdfReader(io.BytesIO(view)).pages[0].get_contents().operations
                forms=[str(a[0]) for a,op in ops if op==b'Do']
                self.assertEqual('/FolioEdit0' not in forms,can_expand)
                # After S the path has ended. A subsequent independent
                # foreign Form is eligible on that otherwise balanced page.
                if not suffix:
                    self.assertIn('/Original',forms)
                if can_expand:
                    self.assertFalse(balanced(ops))
                    self.assertTrue(balanced(ops,allow_open_tail=True))
                    self.assertEqual(reopen(raw,[1]),raw)

    def test_rotated_shows_keep_scale_rise_and_neighbours_after_three_saves(self):
        # One BT contains several independently positioned, overlapping
        # labels. The final label leaves a different rise, width and spacing.
        with fitz.open() as doc:
            page=doc.new_page(width=420,height=330)
            page.insert_font(fontname='helv')
            x=doc.get_new_xref()
            doc.update_object(x,'<<>>')
            doc.update_stream(x,b'''BT
/helv 16 Tf 1 Tc 3 Tw 75 Tz 2 Ts 26 TL .96 .72 -.6 .8 45 105 Tm 0 0 0 rg (Hello A) Tj
/helv 18 Tf 1.3 Tc 2 Tw 130 Tz 3 Ts .8 .6 -.6 .8 47 101 Tm .3 .3 .5 rg (Next) Tj
/helv 17 Tf 0 Tc 1 Tw 120 Tz 4 Ts 1 0 0 1 50 50 Tm .8 .1 .5 rg (Keep) Tj T* (Line 2) Tj ET''')
            page.set_contents(x)
            raw=doc.tobytes()
        def trace(data):
            with fitz.open(stream=data,filetype='pdf') as doc:
                return [(ch[0],*ch[2],*s['dir'],s['size'])
                        for s in doc[0].get_texttrace() for ch in s['chars']]
        before=trace(raw)
        runner="""
            import {fastLayout} from './src/fast-layout.mjs';
            let s=''; for await(const part of process.stdin) s+=part;
            const m=JSON.parse(s);
            const {glyphs,anchors}=fastLayout(m,()=>({fontKey:m.fontKey,width:8}));
            console.log(JSON.stringify({version:1,text:m.text,glyphs,anchors}));
        """
        for color in ('#002255','#552200','#005522'):
            info,choices=models(raw)
            m=next(m for m in choices if m['text']=='Hello A')
            self.assertAlmostEqual(m['rotation'],323.13,places=3)
            self.assertTrue(m['directionSupported'])
            self.assertAlmostEqual(m['runs'][0]['horizontalScale'],90,places=3)
            for run in m['runs']:run['color']=color
            m['fastLayout']=json.loads(subprocess.check_output(
                ['node','--input-type=module','-e',runner],input=json.dumps(m).encode(),cwd=ROOT))
            raw=save(raw,m)
            after=trace(raw)
            self.assertEqual(len(before),len(after))
            for a,b in zip(before,after):
                self.assertEqual(a[0],b[0])
                for x,y in zip(a[1:],b[1:]):self.assertAlmostEqual(x,y,delta=.002)

    def test_partial_crop_needs_complete_visible_saved_scope(self):
        from content import visible_owned_groups
        crop=[30,40,220,160]
        scope=dict(at=3,end=42,count=2)
        mapped=[dict(flowScope=scope,flowText='ab') for _ in range(2)]
        objects=[dict(flowGroup=3,flowText='ab',text=t,flowEditable=True,bounds=b)
                 for t,b in zip('ab',([210,50,215,55],[221,50,228,55]))]
        self.assertEqual(visible_owned_groups(mapped,objects,crop),{3})
        self.assertFalse(visible_owned_groups(mapped,objects,[0,0,100,90]))
        for change in (dict(text='c'),dict(flowEditable=False),dict(flowGroup=5),dict(flowText='b')):
            self.assertFalse(visible_owned_groups(mapped,[objects[0],{**objects[1],**change}],crop))
        self.assertFalse(visible_owned_groups(mapped[:1],objects[:1],crop))

    def test_variation_selector_belongs_to_one_verified_glyph(self):
        from ligatures import cluster, mapped_scalar
        for text,units in [('∑\ufe01',2),('漢\U000e0101',3),('\U00020000\U000e0100',4)]:
            mid=2 if ord(text[0])>0xffff else 1
            gs=[dict(text=c,originX=10,baseline=20,start=a,end=b,fontKey='a')
                for c,a,b in zip(text,[0,mid],[mid,units])]
            available={ord(text[0])}
            self.assertEqual(mapped_scalar(text),text[0])
            self.assertEqual(cluster(gs,0,available),(text[0],text,2))
            self.assertEqual(cluster(gs,0,set())[2],1)
            for change in (dict(originX=12),dict(fontKey='other'),dict(start=mid+1)):
                self.assertEqual(cluster([gs[0],{**gs[1],**change}],0,available)[2],1)

    def test_split_ligature_keeps_a_legacy_suffix_with_the_surviving_letter(self):
        from ligatures import split_suffix
        glyphs=[dict(text=c,start=i,end=i+1,originX=25,baseline=40)
                for i,c in enumerate('fi\x8d')]
        self.assertTrue(split_suffix(glyphs,[1,2],1,{0xfb01}))
        self.assertFalse(split_suffix(glyphs,[1,2],1,set()))
        self.assertFalse(split_suffix(glyphs,[None,2],1,{0xfb01}))
        self.assertTrue(split_suffix(glyphs,[0,1,None,2],3,{0xfb01},'fii\x8d'))
        self.assertFalse(split_suffix(glyphs,[0,1,None,2],3,{0xfb01},'fix\x8d'))
        self.assertFalse(split_suffix(glyphs,[0,1,None,2],3,{0xfb01},'fii\x8f'))
        self.assertFalse(split_suffix(glyphs,[0,2],1,{0xfb01}))
        glyphs[2]['originX']=32
        self.assertFalse(split_suffix(glyphs,[1,2],1,{0xfb01}))
        glyphs[2].update(originX=25,text='o')
        self.assertFalse(split_suffix(glyphs,[1,2],1,{0xfb01}))
        space=[dict(text=c,start=i,end=i+1,originX=25,baseline=40,w=2.4,h=.01)
               for i,c in enumerate('\xa0\x81')]
        self.assertTrue(split_suffix(space,[0,1],1,{160}))
        for change in (dict(h=4),dict(w=5),dict(synthetic=True),dict(baseline=42)):
            self.assertFalse(split_suffix([space[0],{**space[1],**change}],[0,1],1,{160}))

    def test_generated_maps_prefer_the_written_math_symbol_for_shared_outlines(self):
        from generated_cmaps import prefer_written_scalars
        from glyph_writer import GlyphWriter
        import tempfile
        data=(b'1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n'
              b'2 beginbfchar\n<0001> <2a7e>\n<0002> <2295>\nendbfchar\n'
              b'1 beginbfrange\n<0003> <0005> <1000>\nendbfrange\n')
        fixed=prefer_written_scalars(data,{1:0x2212,2:None,4:0x20000})
        self.assertEqual(fixed,data.replace(b'<2a7e>',b'<2212>').replace(
            b'<1000>',b'[<1000> <d840dc00> <1002>]'))
        self.assertEqual(prefer_written_scalars(data,{1:None,2:0x2295,4:0x1001}),data)
        with tempfile.TemporaryDirectory() as tmp, fitz.open() as doc:
            path=Path(tmp)/'alias.otf'
            path.write_bytes(opentype(raw_cff(),{0x2212:1,0x2a7e:1,66:2,32:3}))
            page=doc.new_page(width=120,height=80)
            writer=GlyphWriter(page)
            writer.add('−','−',str(path),10,40,18,(0,0,0))
            writer.finish()
            blob=doc.tobytes()
        from content import map_objects, decoded_texts
        page=PdfReader(io.BytesIO(blob)).pages[0]
        stream,_=map_objects(page)
        self.assertEqual(list(decoded_texts(page,stream).values()),['−'])
        with fitz.open(stream=blob,filetype='pdf') as doc:
            self.assertEqual(doc[0].get_text().strip(),'−')

    def test_story_alias_requires_one_possible_scalar_and_the_same_face(self):
        from generated_cmaps import repair
        face=opentype(raw_cff(),{ord('|'):1,ord('♣'):1,ord('∣'):1,66:2,32:3})
        with fitz.open() as doc:
            page=doc.new_page(width=120,height=90)
            ref=page.insert_font(fontname='Test',fontbuffer=face)
            page.insert_text((20,40),'|B',fontname='Test',fontsize=18)
            mapping=int(doc.xref_get_key(ref,'ToUnicode')[1].split()[0])
            from generated_cmaps import prefer_written_scalars
            doc.update_stream(mapping,prefer_written_scalars(doc.xref_stream(mapping),{1:ord('♣')}))
            raw=doc.tobytes()
        fixed=repair(raw,story_text='|B')
        with fitz.open('pdf',raw) as a, fitz.open('pdf',fixed) as b:
            self.assertEqual(a[0].get_text().strip(),'♣B')
            self.assertEqual(b[0].get_text().strip(),'|B')
            self.assertEqual(a[0].get_pixmap().digest,b[0].get_pixmap().digest)
        for ambiguous in ('|♣B','∣|B','B',''):
            self.assertEqual(repair(raw,story_text=ambiguous),raw)
        self.assertEqual(repair(raw),raw)

    def test_cropped_rotated_table_uses_raw_units_for_cell_hits(self):
        from inspection_source import layout_page
        from table_geometry import inspect_tables
        with fitz.open() as doc:
            page=doc.new_page(width=540,height=480)
            for x in (100,250,400):
                page.draw_line((x,100),(x,250),width=1)
            for y in (100,175,250):
                page.draw_line((100,y),(400,y),width=1)
            page.insert_text((115,140),'Alpha')
            page.set_cropbox(fitz.Rect(40,50,510,450))
            page.set_rotation(90)
            original=doc.tobytes()
        expected=inspect_tables(original,1)
        self.assertEqual(expected[0]['cells'][-1]['bounds'],[210,125,360,200])
        for unit in (.5,2.5,10):
            with self.subTest(unit=unit),p.open(io.BytesIO(original)) as doc:
                doc.pages[0].obj.UserUnit=unit
                data=save_bytes(doc)
                self.assertEqual(inspect_tables(data,1),expected)
                with fitz.open(stream=data,filetype='pdf') as analysis:
                    raw=layout_page(analysis,1)
                    self.assertEqual(tuple(raw.rect),(0,0,470,400))
                    self.assertEqual(raw.get_text().strip(),'Alpha')
                with fitz.open(stream=data,filetype='pdf') as check:
                    self.assertEqual(check[0].rotation,90)
                    self.assertEqual(tuple(check[0].rect),(0,0,400*unit,470*unit))

    def test_hidden_form_layer_stays_hidden_in_inspection_and_rendered_preview(self):
        from preview_page import render_page
        import pypdfium2 as pdfium
        with p.Pdf.new() as pdf:
            pdf.add_blank_page(page_size=(240,180))
            page=pdf.add_blank_page(page_size=(240,180))
            layer=pdf.make_indirect(p.Dictionary(Type=p.Name.OCG,Name='Hidden form'))
            config=p.Dictionary(BaseState=p.Name.ON,OFF=[layer],Order=[layer])
            pdf.Root.OCProperties=p.Dictionary(OCGs=[layer],D=config)
            form=p.Stream(pdf,b'1 0 0 rg 0 0 50 50 re f')
            form.Type=p.Name.XObject
            form.Subtype=p.Name.Form
            form.BBox=[0,0,50,50]
            form.Resources=p.Dictionary()
            form.OC=layer
            page.Resources=p.Dictionary(XObject=p.Dictionary(Square=form))
            page.Contents=p.Stream(pdf,b'0 0 1 rg 120 75 15 15 re f /Square Do')
            raw=save_bytes(pdf)
        def pdfium_pixels(blob,n):
            with pdfium.PdfDocument(blob) as d:
                page=d[n]
                bitmap=page.render(scale=2)
                try:return bitmap.to_pil().tobytes()
                finally:bitmap.close();page.close()
        original=pixels(raw,1)
        baseline=pdfium_pixels(raw,1)
        for copy in (inspection_source(raw,2)[0],render_page(raw,2)):
            with p.open(io.BytesIO(copy)) as pdf:
                self.assertEqual(len(pdf.pages),1)
                self.assertEqual(pdf.pages[0].Resources.XObject.Square.OC.objgen,
                                 pdf.Root.OCProperties.D.OFF[0].objgen)
                del pdf.Root['/OCProperties']
                self.assertNotEqual(pixels(save_bytes(pdf)),original)
            self.assertEqual(pixels(copy),original)
            self.assertEqual(pdfium_pixels(copy,0),baseline)

    def test_rtl_catalog_keeps_latin_text_and_source_ownership_in_preview_and_apply(self):
        from preview_page import render_page
        with fitz.open() as doc:
            doc.new_page(width=300,height=140)
            page=doc.new_page(width=300,height=140)
            page.insert_text((20,70),'Allen, D. 2023. (1)',fontsize=14)
            doc.xref_set_key(doc.pdf_catalog(),'ViewerPreferences','<< /Direction /R2L /PrintScaling /None >>')
            raw=doc.tobytes()
        for copy in (inspection_source(raw,2)[0],render_page(raw,2)):
            with p.open(io.BytesIO(copy)) as pdf:
                self.assertEqual(pdf.Root.ViewerPreferences.Direction,p.Name.R2L)
                self.assertNotIn('/PrintScaling',pdf.Root.ViewerPreferences)
        info,choices=models(raw,2)
        item,=choices
        self.assertEqual(item['text'],'Allen, D. 2023. (1)')
        self.assertEqual(item['sources'][0]['signature'],info['objects'][0]['signature'])
        item['text']='Allen, D. 2024. (1)'
        saved=save(raw,item,2)
        self.assertEqual(models(saved,2)[1][0]['text'],item['text'])
        with p.open(io.BytesIO(saved)) as pdf:
            self.assertEqual(pdf.Root.ViewerPreferences.Direction,p.Name.R2L)
            self.assertEqual(str(pdf.Root.ViewerPreferences.PrintScaling),'/None')
        item['sources'][0]['signature']='0'*20
        with self.assertRaises(ValueError):
            save(raw,item,2)

    def test_latin_order_requires_matching_glyphs_on_one_baseline(self):
        from content import restore_ltr_run
        def latin():
            return {'text':'B )A(', 'matrix':[1,0,0,1,10,20], 'signature':'original',
                    'glyphs':[dict(text=c,originX=x,baseline=50) for c,x in
                              zip('B )A(',(40,35,10,20,30))]}
        d=latin()
        restore_ltr_run({},d,'(A) B')
        self.assertEqual((d['text'],d['signature']),('(A) B','original'))
        self.assertEqual(''.join(g['text'] for g in d['glyphs']),d['text'])
        for src in ('(C) B','(A) ب','(A)'):
            d=latin()
            restore_ltr_run({},d,src)
            self.assertEqual(d,latin())
        d=latin()
        d['glyphs'][0]['baseline']=15
        restore_ltr_run({},d,'(A) B')
        self.assertEqual(d['text'],'B )A(')
        quote={'text':'“','matrix':[1,0,0,1,0,0],
               'glyphs':[dict(text='“',originX=20,baseline=30)]}
        restore_ltr_run({'actualText':'”'},quote,'”')
        self.assertEqual(quote['text'],'”')

    def test_direct_form_font_uses_the_embedded_type1c_program(self):
        from font_match import load_font
        with p.Pdf.new() as doc:
            page=doc.add_blank_page(page_size=(300,140))
            program=doc.make_stream(raw_cff())
            program.Subtype=p.Name.Type1C
            descriptor=p.Dictionary(Type=p.Name.FontDescriptor,FontFile3=program,
                FontName=p.Name('/ABCDEF+FolioQA'),Flags=32,FontBBox=[-200,-200,900,1000],
                Ascent=800,Descent=-200,CapHeight=700,ItalicAngle=0,StemV=80)
            font=p.Dictionary(Type=p.Name.Font,Subtype=p.Name.Type1,BaseFont=descriptor.FontName,
                FirstChar=65,LastChar=66,Widths=[653,415],Encoding=p.Name.WinAnsiEncoding,
                FontDescriptor=descriptor)
            form=doc.make_stream(b'BT /F1 16 Tf 10 70 Td (AB) Tj ET')
            form.Type=p.Name.XObject
            form.Subtype=p.Name.Form
            form.BBox=[0,0,300,140]
            form.Resources=p.Dictionary(Font=p.Dictionary(F1=font))
            page.Resources=p.Dictionary(XObject=p.Dictionary(X=form))
            page.Contents=doc.make_stream(b'q /X Do Q')
            raw=save_bytes(doc)
        with p.open(io.BytesIO(raw)) as doc:
            self.assertFalse(doc.pages[0].Resources.XObject.X.Resources.Font.F1.is_indirect)
        info,choices=models(raw)
        obj=next(o for o in info['objects'] if o.get('text')=='AB')
        self.assertTrue(obj['fontEmbedded'])
        self.assertEqual(obj['fontResolution'],'embedded',obj.get('fontFallback'))
        face=fitz.Font(fontfile=load_font(obj['fontKey'])['path'])
        self.assertAlmostEqual(face.glyph_advance(ord('A')),.653,places=5)
        self.assertAlmostEqual(face.glyph_advance(ord('B')),.415,places=5)
        first,=choices
        first['text']='BA'
        saved=save(raw,first)
        self.assertEqual([m['text'] for m in models(saved)[1]],['BA'])

    def test_sparse_identity_subset_keeps_used_gids_and_nonprinting_characters(self):
        import struct
        from fontTools.pens.ttGlyphPen import TTGlyphPen
        from font_match import prepared_font, populated_coverage
        from font_metrics import sparse_identity_map, identity_coverage, restore_cid_advances
        from font_sfnt import build
        order=['.notdef']+['gid%d'%gid for gid in range(1,530)]
        glyphs={name:TTGlyphPen(None).glyph() for name in order}
        for gid in (4,521):
            pen=TTGlyphPen(None)
            pen.moveTo((0,0))
            pen.lineTo((200,0))
            pen.lineTo((100,300))
            pen.closePath()
            glyphs[order[gid]]=pen.glyph()
        codes={i:0x4e00+i for i in range(1,len(order))}
        codes.update({1:32,2:0x301,3:0x200d,4:65,521:0x20001})
        cmap={chr(i):chr(cp) for i,cp in codes.items()}
        f=FontBuilder(1000,isTTF=True)
        f.setupGlyphOrder(order)
        f.setupCharacterMap({cp:order[i] for i,cp in codes.items()})
        f.setupGlyf(glyphs)
        f.setupHorizontalMetrics({name:(500 if i in (1,4) else 0,0) for i,name in enumerate(order)})
        f.setupHorizontalHeader(ascent=800,descent=-200)
        f.setupOS2(sTypoAscender=800,sTypoDescender=-200,usWinAscent=800,usWinDescent=200)
        f.setupNameTable({'familyName':'FolioSparse','styleName':'Regular','psName':'FolioSparse'})
        f.setupPost()
        stream=io.BytesIO()
        f.save(stream)
        blob=stream.getvalue()
        parts=tables(blob)
        self.assertEqual(parts[b'head'][50:52],b'\0\0')
        parts[b'head']=parts[b'head'][:50]+b'\0\1'+parts[b'head'][52:]
        parts[b'loca']=b''.join(struct.pack('>I',2*n) for n, in struct.iter_unpack('>H',parts[b'loca']))
        shared={}
        for program in (blob,build(blob[:4],parts)):
            small=sparse_identity_map(program,cmap,shared)
            self.assertEqual(set(map(ord,small)),{1,2,3,4,521})
            self.assertEqual(len(cmap),529)
            mapping={ord(char):ord(code) for code,char in small.items()}
            fixed=restore_cid_advances(program,{'/W':[521,[620]]},mapping)
            converted=prepared_font(fixed,mapping)
            face=fitz.Font(fontbuffer=converted)
            actual=identity_coverage(converted,mapping,face)
            self.assertEqual(actual,{32,0x301,0x200d,65,0x20001})
            self.assertEqual(actual,populated_coverage(converted,mapping))
            self.assertAlmostEqual(face.glyph_advance(0x20001),.62,places=5)
        self.assertEqual(len(shared),1)

    def test_preflight_counts_operators_and_skips_embedded_data(self):
        from form_compat import exceeds_form_budget
        pad=b'%'+b' BT c m Tj '*100000+b'\n'
        stream=pad+b'q BI /W 1 /H 1 /CS /G /BPC 8 ID x EI Q BT [(m c l)] TJ ET'
        self.assertFalse(exceeds_form_budget(stream,6))
        self.assertTrue(exceeds_form_budget(stream,5))
        self.assertTrue(exceeds_form_budget(b'1 2 m 3 4 l S\n'*81000,200000))

    def test_curves_do_not_add_or_remove_table_borders(self):
        from table_geometry import inspect_tables
        import table_geometry
        with fitz.open() as doc:
            page=doc.new_page(width=300,height=230)
            for i in range(4):
                page.draw_line((20+i*70,30),(20+i*70,120))
                page.draw_line((20,30+i*30),(230,30+i*30))
                page.draw_circle((30+i*50,170),8)
            page.draw_rect((250,30,260,120))
            page.insert_text((27,50),'A')
            page.insert_text((110,80),'B')
            data=doc.tobytes()
        with patch.object(table_geometry,'_table_paths',lambda page:page.get_drawings()):
            expected=inspect_tables(data,1)
        self.assertTrue(expected)
        self.assertEqual(inspect_tables(data,1),expected)

    def test_exact_gsub_ligature_repairs_only_absent_generated_mappings(self):
        from shaped_cmaps import repair_story_ligatures
        from story import map_glyphs
        blob=ligature_fragment()
        word='\u09cd\u09af'
        corrected=repair_story_ligatures(blob,word)
        self.assertNotEqual(corrected,blob)
        with fitz.open(stream=blob,filetype='pdf') as before, fitz.open(stream=corrected,filetype='pdf') as after:
            self.assertEqual(before[0].get_pixmap().samples,after[0].get_pixmap().samples)
            self.assertEqual(after[0].get_text().strip(),word)
            glyphs,complete=map_glyphs(after[0],word)
            self.assertTrue(complete)
            self.assertEqual(glyphs[-1]['end'],2)
        for wrong in (word[::-1],word+'x','x'+word,'\u09cd\u09b0','\u09cd'):
            self.assertEqual(repair_story_ligatures(blob,wrong),blob)
        self.assertEqual(repair_story_ligatures(corrected,word[::-1]),corrected)

    def test_soft_hyphen_after_expanded_ligatures_needs_an_exact_prefix(self):
        from content import discretionary_end
        source='oﬃ\x81ce ﬁ\x8dles\xad'
        description={'text':'offi\x81ce fi\x8dles-','glyphs':[{'text':'-'}]}
        self.assertTrue(discretionary_end({},description,source))
        self.assertTrue(discretionary_end({'actualText':source},description,source))
        self.assertFalse(discretionary_end({'actualText':description['text']},description,source))
        for other in (source[:-1]+'-',source.replace('\x8d',''),source.replace('o','ⓞ'),None):
            self.assertFalse(discretionary_end({},description,other))
        self.assertFalse(discretionary_end({},{**description,'glyphs':[]},source))

    def test_story_discretionary_hyphens_have_valid_offsets_whether_drawn_or_suppressed(self):
        from story import map_glyphs
        for painted in ('co-', 'co'):
            with fitz.open() as doc:
                page=doc.new_page(width=140,height=80)
                page.insert_text((10,20),painted)
                page.insert_text((10,40),'op')
                glyphs,ok=map_glyphs(page,'co\xad\nop')
                self.assertTrue(ok)
                self.assertEqual(glyphs[-2]['start'],4)
                self.assertFalse(map_glyphs(page,'co+\nop')[1])

    def test_one_character_with_distinct_outlines_keeps_the_original_identity_codes(self):
        from cid_variants import CIDVariants, identity_codes
        from pypdf.generic import ByteStringObject as B, NumberObject as N
        import font_match
        import tempfile
        program=opentype(cid_wrapper([1,0,0,1,0,0]))
        # Both CIDs decode to 'A'. The second refers to a different contour
        # with a different advance. Simulate CID values unrelated to GIDs.
        def variants():
            return CIDVariants(program, 'Folio', {65:1, 32:3},
                               {'\x14':'A','\x05':'A','\x09':'𑀑'},
                               {65:{1,2}}, {20:1,5:2,9:3}, None, 'base')
        with tempfile.TemporaryDirectory() as tmp, patch.object(font_match,'CACHE',Path(tmp)):
            choice=variants()
            budget=[1024*1024,1]
            regular={'text':'A','fontKey':'base'}
            choice.assign(regular,([B(b'\0\x14')],b'Tj'),budget)
            self.assertEqual(regular['fontKey'],'base')
            cap={'text':'A','fontKey':'base'}
            choice.assign(cap,([N(80),N(5),B(b'\0\x05')],b'"'),budget)
            key=cap['fontKey']
            self.assertNotEqual(key,'base')
            face=TTFont(io.BytesIO((Path(tmp)/(key+'.ttf')).read_bytes()))
            self.assertEqual(face.getGlyphID(face.getBestCmap()[65]),2)
            self.assertEqual(face['hmtx'][face.getBestCmap()[65]][0],415)
            mixed={'text':'A𑀑AA','fontKey':'base'}
            op=([ArrayObject([B(b'\0\x14\0\x09'),N(-150),B(b'\0\x05\0\x14')])],b'TJ')
            self.assertEqual(list(identity_codes(op)),[20,9,5,20])
            choice.assign(mixed,op,budget)
            self.assertEqual(mixed['fontSpans'],[
                {'start':0,'fontKey':'base'},{'start':3,'fontKey':key},{'start':4,'fontKey':'base'}])
            self.assertEqual(budget[1],0)
            with self.assertRaises(ValueError):choice.assign({'text':'AAAA'},op,budget)
            with self.assertRaises(ValueError):choice.assign(cap,([B(b'\0')],b'Tj'),budget)
            with self.assertRaises(ValueError):variants().assign(cap,([B(b'\0\x05')],b"'"),budget)

    def test_cid_identity_matrix_preserves_text_shape_and_advances(self):
        from fontTools.pens.recordingPen import RecordingPen
        source=cid_wrapper([1,0,0,1,0,0])
        raw=tables(source)[b'CFF ']
        original=TTFont(io.BytesIO(source))
        def shapes(f):
            glyphs=f.getGlyphSet()
            for name in f.getGlyphOrder():
                pen=RecordingPen()
                glyphs[name].draw(pen)
                yield pen.value, f['hmtx'][name][0]
        for blob in (opentype(source),opentype(raw,{65:1,66:2,32:3})):
            face=TTFont(io.BytesIO(blob))
            top=face['CFF '].cff.topDictIndex[0]
            self.assertNotIn('FontMatrix',top.FDArray[0].rawDict)
            self.assertEqual(top.FDSelect.gidArray,[0]*4)
            self.assertEqual(list(shapes(face)),list(shapes(original)))
            self.assertEqual(face.getBestCmap(),original.getBestCmap())
            # The raw CFF wrapper is serialized in FontBuilder table order.
            # Subsequent sfnt normalization must retain the same CFF program.
            normalized=opentype(blob)
            self.assertEqual(tables(blob)[b'CFF '],tables(normalized)[b'CFF '])
            self.assertEqual(normalized,opentype(normalized))
        matrix=[1,0,0,1,4,0]
        font=TTFont(io.BytesIO(opentype(cid_wrapper(matrix))))
        self.assertEqual(font['CFF '].cff.topDictIndex[0].FDArray[0].rawDict['FontMatrix'],matrix)

    def test_generated_cid_cff_keeps_subroutine_operands_and_mixed_fonts(self):
        import tempfile
        from cff_subset import sparse_program
        from font_metrics import subset_fonts
        from font_match import populated_coverage
        from font_sfnt import checksum
        from glyph_writer import GlyphWriter
        from fontTools.pens.recordingPen import RecordingPen
        source=opentype(cid_wrapper([1,0,0,1,0,0],subr=True))
        def shape(program):
            face=TTFont(io.BytesIO(program))
            pen=RecordingPen()
            face.getGlyphSet()['cid00002'].draw(pen)
            return pen.value
        expected=shape(source)
        self.assertTrue(any(op=='curveTo' for op,_ in expected))
        self.assertIsNone(sparse_program(opentype(raw_cff(),{65:1}),{1}))
        with self.assertRaises(ValueError):
            sparse_program(source,{4})
        for mix in (False,True):
            with self.subTest(mixed=mix), tempfile.TemporaryDirectory() as tmp, fitz.open() as doc:
                path=Path(tmp)/'test.otf'
                path.write_bytes(source)
                page=doc.new_page(width=230,height=80)
                writer=GlyphWriter(page)
                writer.add('B','B',str(path),10,40,24,[0,0,0])
                if mix:
                    writer.add('Right','Right',str(ROOT/'native/fonts/DejaVuSans.ttf'),70,40,18,[0,0,0])
                writer.finish()
                before=doc.tobytes()
                subset_fonts(doc,None if mix else writer.written_gids)
                after=doc.tobytes()
                with fitz.open('pdf',before) as a, fitz.open('pdf',after) as b:
                    self.assertEqual(a[0].get_pixmap(dpi=180).digest,b[0].get_pixmap(dpi=180).digest)
                    self.assertEqual(b[0].get_text().split(),['B','Right'] if mix else ['B'])
                    ref,=[f[0] for f in b[0].get_fonts() if f[1]=='otf']
                    program=b.extract_font(ref)[3]
                    self.assertEqual(checksum(program),0xb1b0afba)
                    self.assertEqual(populated_coverage(program,{65,66}),{66})
                    self.assertEqual(shape(program),expected)

    def test_same_name_distinct_cff_subsets_survive_truetype_subsetting(self):
        import tempfile
        from cff_subset import sparse_program
        from font_match import populated_coverage
        from font_metrics import subset_fonts
        from glyph_writer import GlyphWriter
        source=opentype(cid_wrapper([1,0,0,1,0,0],subr=True))
        with tempfile.TemporaryDirectory() as tmp, fitz.open() as doc:
            page=doc.new_page(width=230,height=90)
            writer=GlyphWriter(page)
            for gid,letter in enumerate('AB',1):
                path=Path(tmp)/(letter+'.otf')
                path.write_bytes(sparse_program(source,{gid}))
                writer.add(letter,letter,str(path),25+gid*34,50,25,(0,0,0))
            writer.add('2','2',str(ROOT/'native/fonts/DejaVuSans.ttf'),145,50,18,(0,0,0))
            writer.finish()
            before=doc.tobytes()
            subset_fonts(doc,writer.written_gids)
            after=doc.tobytes(garbage=3,deflate=True)
            with fitz.open('pdf',before) as a, fitz.open('pdf',after) as b:
                self.assertEqual(a[0].get_pixmap(dpi=216).digest,b[0].get_pixmap(dpi=216).digest)
                fonts=[b.extract_font(o[0])[3] for o in b[0].get_fonts() if o[1]=='otf']
                self.assertEqual(len(fonts),2)
                self.assertNotEqual(fonts[0],fonts[1])
                self.assertEqual([populated_coverage(f,{65,66}) for f in fonts],[{65},{66}])

    def test_cid_labels_require_every_cubic_and_width_and_the_exact_source_bytes(self):
        from types import SimpleNamespace
        from fontTools.pens.ttGlyphPen import TTGlyphPen
        from cid_outline_text import match_subset,suggest
        names=['.notdef','one','two','space']
        font=FontBuilder(1000,isTTF=True)
        font.setupGlyphOrder(names)
        font.setupCharacterMap({49:'one',50:'two',32:'space'})
        glyphs={}
        for i,name in enumerate(names):
            pen=TTGlyphPen(None)
            if i in (1,2):
                pen.moveTo((0,0))
                pen.qCurveTo((150,300*i),(300,0))
                pen.lineTo((200,-20))
                pen.closePath()
            glyphs[name]=pen.glyph()
        font.setupGlyf(glyphs)
        font.setupHorizontalMetrics({n:(500,0) for n in names})
        font.setupHorizontalHeader(ascent=800,descent=-200)
        def program(delta=0,width=500):
            chars={}
            for i in range(1,4):
                pen=T2CharStringPen(width if i==2 else 500,None)
                if i<3:
                    # The same closed shape, reversed and starting elsewhere.
                    pen.moveTo((200,-20))
                    pen.lineTo((300,0))
                    pen.curveTo((200,200*i),(100+(delta if i==2 else 0),200*i),(0,0))
                    pen.closePath()
                chars['cid%05d'%i]=pen.getCharString(private=SimpleNamespace(
                    nominalWidthX=0,defaultWidthX=0,Subrs=[]))
            return SimpleNamespace(ROS=('Adobe','Identity',0),FontMatrix=[.001,0,0,.001,0,0],
                                   charset=['.notdef',*chars],CharStrings=chars)
        self.assertEqual(match_subset(program(),font.font),{1:('1',500),2:('2',500),3:(' ',500)})
        self.assertIsNone(match_subset(program(delta=1),font.font))
        self.assertIsNone(match_subset(program(width=499),font.font))
        labels={'\1':'1','\2':'2'}
        show=([[b'\0\1',16,b'\0\2']],b'TJ')
        obj=dict(text='\1\2',glyphs=[{'text':'\1'},{'text':'\2'}],renderMode=0,signature='stable',
                 flowEditable=True,fontKey='embedded')
        suggest(obj,{'semanticScopes':[{}]},show,labels)
        suggest(obj,{},([b'\0\1\0\1'],b'Tj'),labels)
        suggest(obj,{},([b'\0\1\0'],b'Tj'),labels)
        self.assertEqual(obj['text'],'\1\2')
        suggest(obj,{},show,labels)
        self.assertEqual(obj['text'],'12')
        self.assertEqual([g['text'] for g in obj['glyphs']],['1','2'])
        self.assertEqual((obj['signature'],obj['fontKey'],obj['outlineInferred']),('stable','embedded',True))

    def test_two_symbol_cmaps_need_verified_source_bytes_outlines_and_positions(self):
        from fontTools.ttLib.tables._c_m_a_p import CmapSubtable
        from symbolic_text import _symbol_reference, match_symbol_subset, recover, suggest
        from pypdf.generic import ByteStringObject
        font = ROOT/'native/fonts/DejaVuSans.ttf'
        name = 'ABCDEF+DejaVuSans'
        key = 'symbol-fixture'
        with patch('font_match.load_font', return_value={'path':font}):
            reference = _symbol_reference(key)
        with TTFont(font, recalcBBoxes=False, recalcTimestamp=False) as face:
            source = face.getBestCmap()
            mac = CmapSubtable.newSubtable(0)
            mac.platformID, mac.platEncID, mac.language = 1, 0, 0
            mac.cmap = {code:source[ord(ch)] for code,ch in zip((0,32,65,144,202,254), 'Matrix')}
            win = CmapSubtable.newSubtable(4)
            win.platformID, win.platEncID, win.language = 3, 0, 0
            win.cmap = {0xf000 + k:v for k,v in mac.cmap.items()}
            face['cmap'].tables = [mac, win]
            def encoded():
                data = io.BytesIO()
                face.save(data)
                return data.getvalue()
            blob = encoded()
            by_code = match_symbol_subset(blob, name, reference)
            self.assertEqual(''.join(by_code[i][0] for i in mac.cmap), 'Matrix')
            widths = [0] * 255
            for k, (_, advance, _) in by_code.items():
                widths[k] = round(advance)
            font_desc = {'/Subtype':'/TrueType','/FirstChar':0,'/Widths':widths}
            with patch('font_resolver.resolve_name', return_value={'fontKey':key,'fontResolution':'system-name'}):
                recovered = recover(font_desc, {'/Flags':4}, blob, name)
                self.assertEqual((recovered.key,recovered.mapping), (key,by_code))
                widths[65] += 1
                self.assertIsNone(recover(font_desc, {'/Flags':4}, blob, name))
                widths[65] -= 1
                self.assertIsNone(recover({**font_desc, '/Encoding':'/WinAnsiEncoding'}, {'/Flags':4}, blob, name))
                self.assertIsNone(recover({**font_desc, '/ToUnicode':None}, {'/Flags':4}, blob, name))
            for code in (0, 32, 202):
                ch, _, (l,b,r,t) = by_code[code]
                original = dict(text='',flowEditable=True,signature='original',size=12,
                                fontBold=True,bold=True,renderMode=0,
                                matrix=[1,0,0,1,40,120],
                                bounds=[40+l*12,120+b*12,40+r*12,120+t*12])
                op = ([ByteStringObject(bytes([code]))], b'Tj')
                obj = original.copy()
                suggest(obj, {}, op, recovered, 180)
                self.assertEqual((obj['text'],obj['signature']), (ch,'original'))
                self.assertTrue(obj['outlineInferred'])
                self.assertFalse(obj['bold'])
                painted = {**original, 'renderMode':2}
                suggest(painted, {}, op, recovered, 180)
                self.assertTrue(painted['bold'])
                self.assertFalse(painted['fontBold'])
                self.assertEqual(obj['glyphs'][0]['baseline'], 60)
                for state in ({'structureScopes':[{}]}, {'semanticScopes':[{}]}, {'flowGroup':0}):
                    untouched = original.copy()
                    suggest(untouched, state, op, recovered, 180)
                    self.assertEqual(untouched, original)
                moved = {**original, 'matrix':[1,0,0,1,41,120]}
                suggest(moved, {}, op, recovered, 180)
                self.assertFalse(moved.get('outlineInferred'))
            def glyph(code, x, label):
                l,b,r,t = by_code[code][2]
                return dict(text=label, originX=x, baseline=60, x=x+12*l, y=60-12*t,
                            w=12*(r-l), h=12*(t-b))
            op = ([[ByteStringObject(bytes([0])), -10, ByteStringObject(bytes([32]))]], b'TJ')
            obj = {**original, 'text':'fi ', 'glyphs':[glyph(0,40,'f'),glyph(0,40,'i'),glyph(32,55,' ')]}
            bad = {**obj, 'glyphs':[glyph(0,40,'f'),glyph(0,40.5,'i'),glyph(32,55,' ')]}
            suggest(bad, {}, op, recovered, 180)
            self.assertFalse(bad.get('outlineInferred'))
            suggest(obj, {}, op, recovered, 180)
            self.assertEqual(obj['text'], 'Ma')
            self.assertEqual([g['originX'] for g in obj['glyphs']], [40,55])
            win.cmap[0xf000] = mac.cmap[32]
            self.assertIsNone(match_symbol_subset(encoded(), name, reference))
            win.cmap[0xf000] = mac.cmap[0]
            coords = face['glyf'][mac.cmap[0]].coordinates
            x, y = coords[0]
            coords[0] = (x+1, y)
            self.assertIsNone(match_symbol_subset(encoded(), name, reference))

    def test_symbolic_subset_requires_all_outlines_advances_and_original_bytes(self):
        from fontTools.ttLib.tables._c_m_a_p import CmapSubtable
        from symbolic_text import _reference,match_face,suggest
        from pypdf.generic import ByteStringObject
        font=ROOT/'native/fonts/DejaVuSans.ttf'
        with patch('font_match.load_font',return_value={'path':font}):
            reference=_reference('fixture-regular')
        face=TTFont(font,recalcBBoxes=False,recalcTimestamp=False)
        source=face.getBestCmap()
        mac=CmapSubtable.newSubtable(6)
        mac.platformID=1
        mac.platEncID=mac.language=0
        alphabet='Latex A'
        mac.cmap={i+33:source[ord(c)] for i,c in enumerate(alphabet)}
        face['cmap'].tables=[mac]
        def serialized():
            out=io.BytesIO()
            face.save(out)
            return out.getvalue()
        name='ABCDEF+DejaVuSans'
        encoded=serialized()
        mapping=match_face(encoded,name,reference)
        codes='!"#$'
        self.assertEqual(''.join(mapping[c] for c in codes),'Late')
        self.assertIsNone(match_face(encoded,'ABCDEF+Other',reference))
        op=([ByteStringObject(codes.encode())],b'Tj')
        for state in [{'semanticScopes':[{}]},{'structureScopes':[{}]},{'flowGroup':0},{}]:
            obj={'text':codes,'flowEditable':True,'signature':'stable','glyphs':[{'text':c} for c in codes]}
            suggest(obj,state,op,('fixture-regular',mapping))
            expected=codes if state else 'Late'
            self.assertEqual(obj['text'],expected)
            self.assertEqual(''.join(g['text'] for g in obj['glyphs']),expected)
            self.assertEqual(obj['signature'],'stable')
            self.assertEqual(bool(obj.get('outlineInferred')),not state)
        obj={'text':codes,'flowEditable':True,'glyphs':[{'text':c} for c in codes]}
        suggest(obj,{},([ByteStringObject(b'???')],b'Tj'),('fixture-regular',mapping))
        self.assertEqual(obj['text'],codes)
        glyph=mac.cmap[33]
        advance,bearing=face['hmtx'][glyph]
        face['hmtx'][glyph]=(advance+1,bearing)
        self.assertIsNone(match_face(serialized(),name,reference))
        face['hmtx'][glyph]=(advance,bearing)
        coords=face['glyf'][glyph].coordinates
        x,y=coords[0]
        coords[0]=(x+1,y)
        self.assertIsNone(match_face(serialized(),name,reference))

    def test_malformed_transform_ends_at_restore_and_preserves_numeric_tokens(self):
        from content import matrix_at,map_objects
        from p8_helpers import inspect
        from pypdf.generic import ContentStream
        broken=b'6.2996 -1.88E-7 -9.4E-8 7.691 88.9 224.42 cm'
        with p.Pdf.new() as doc:
            page=doc.add_blank_page()
            font=doc.make_indirect(p.Dictionary(Type=p.Name.Font,Subtype=p.Name.Type1,BaseFont=p.Name.Courier))
            page.Resources=p.Dictionary(Font=p.Dictionary(F=font))
            page.Contents=doc.make_stream(
                b'% 3.2E-7 4.7E-9\n'
                b'BT /F 12 Tf 40 610 Td (First 3.2E-7) Tj ET\n'
                b'q '+broken+b' q 1 0 0 1 5 5 cm 30 40 50 60 re f Q Q\n'
                b'q 1 0 0 1 5 5 cm BT /F 12 Tf 40 70 Td (Last) Tj ET Q')
            raw=save_bytes(doc)
        stream,mapped=map_objects(PdfReader(io.BytesIO(raw)).pages[0])
        self.assertEqual(len(mapped),3)
        cache={}
        self.assertTrue(mapped[1]['invalidTransform'])
        with self.assertRaises(ValueError):
            matrix_at(stream,mapped[1]['at'],cache)
        self.assertEqual(matrix_at(stream,mapped[2]['at'],cache),(1,0,0,1,5,5))
        self.assertFalse(mapped[2]['clipBounds'])
        rebuilt=ContentStream(None,None)
        rebuilt.operations=stream.operations
        self.assertIn(broken,b' '.join(rebuilt.get_data().split()))
        info,items=models(raw)
        item=next(m for m in items if m['text']=='Last')
        item['text']='Next'
        saved=save(raw,item)
        self.assertIn(broken,b' '.join(PdfReader(io.BytesIO(saved)).pages[0].get_contents().get_data().split()))
        texts=[o['text'] for o in inspect(saved)['objects'] if o['type']=='text']
        self.assertIn('First 3.2E-7',texts)
        self.assertIn('Next',''.join(texts))

    def test_inverse_form_roundoff_uses_an_inscribed_clip(self):
        from clip_contract import clip_states, validate_ink, _rect_clip
        points=[(-14400,-14400),(28800,-14400.0009765625),
                (28800,28800),(-14399.9990234375,28800)]
        self.assertEqual(_rect_clip(points),(-14399.9990234375,-14400,28800,28800))
        self.assertIsNone(_rect_clip([points[i] for i in (0,2,1,3)]))
        self.assertIsNone(_rect_clip([(0,0),(0,0),(2,3),(2,3)]))
        def clip(matrix, rect):
            return clip_states([(matrix,b'cm'),(rect,b're'),([],b'W'),([],b'n')])[3][0]
        r = [-14400,-14400,43200,43200]
        matrix = [1,2e-9,-2e-9,1,0,0]
        fitted = clip(matrix, r)
        self.assertGreater(fitted[0], -14400)
        self.assertLess(fitted[3], 28800)
        validate_ink([[0,0,480,628]], [fitted])
        with self.assertRaises(ValueError):
            validate_ink([[-15000,0,20,30]], [fitted])
        self.assertIsNone(clip([1,.02,-.02,1,0,0], r))
        self.assertIsNone(clip([1,.01,0,1,0,0], [0,0,.01,.01]))
        self.assertEqual(clip([0,1,-1,0,0,0], [0,0,22,20]), (-20,0,0,22))

    def test_ambiguous_geometry_never_grants_editability(self):
        from clip_contract import clip_states,concatenate
        for values in ([],[1,2,3],[1,0,0,1,0,0,1],[1,0,None,1,0,0],[1,0,0,1,0,float('inf')]):
            self.assertIsNone(concatenate((1,0,0,1,0,0),values))
            state=clip_states([([],b'q'),(values,b'cm'),([],b'q'),([],b'Q'),([],b'Q')])
            self.assertEqual(state[3],(None,))
            self.assertEqual(state[4],())
        state=clip_states([([],b'q'),([1,2],b're'),([],b'W'),([],b'n'),([],b'Q')])
        self.assertEqual(state[3],(None,))
        self.assertEqual(state[4],())

    def test_true_curve_extrema_and_empty_space_match_independent_fonttools_pass(self):
        raw=raw_cff()
        blob=opentype(raw,{65:1,66:2,32:3})
        self.assertEqual(blob,opentype(raw,{65:1,66:2,32:3}))
        original=TTFont(io.BytesIO(blob),recalcBBoxes=True,recalcTimestamp=False)
        out=io.BytesIO()
        original.save(out)
        recalc=TTFont(io.BytesIO(out.getvalue()))
        before=TTFont(io.BytesIO(blob))
        for table,fields in [('hhea',('advanceWidthMax','minLeftSideBearing','minRightSideBearing','xMaxExtent')),
                             ('head',('xMin','xMax','yMin','yMax'))]:
            for field in fields:
                self.assertEqual(getattr(before[table],field),getattr(recalc[table],field),field)
        self.assertEqual(before['CFF '].cff.topDictIndex[0].FontBBox,
                         recalc['CFF '].cff.topDictIndex[0].FontBBox)
        self.assertEqual(before['hhea'].advanceWidthMax,728)

    def test_shared_widths_preserve_shape_defaults_and_numeric_precision(self):
        def widths(n):
            return ArrayObject([NumberObject(21),ArrayObject([FloatObject(n),NumberObject(500)])])
        self.assertEqual(_width_identity(widths(43.125)),_width_identity(widths(43.125)))
        self.assertNotEqual(_width_identity(widths(43.12500001)),_width_identity(widths(43.12500002)))
        self.assertIsNone(_width_identity(ArrayObject([NameObject('/Other')])))
        self.assertNotEqual(_width_identity(widths(43.125)),
            _width_identity(ArrayObject([NumberObject(21),FloatObject(43.125),NumberObject(500)])))

    def test_private_view_handles_more_than_256_edit_layers_without_a_writer_clone(self):
        raw=dense_forms()
        with patch('pdf_writer.clone_document',side_effect=AssertionError('Unexpected clone')):
            focused,n=inspection_source(raw,1)
        self.assertEqual(n,1)
        self.assertEqual(pixels(raw),pixels(focused))
        with p.open(io.BytesIO(focused)) as d:
            self.assertFalse(any(str(op)=='Do' for _,op in p.parse_content_stream(d.pages[0])))
        info,choices=models(raw)
        self.assertEqual(len(choices),270)
        self.assertEqual(info['editSummary']['nestedTextObjects'],0)
        last=next(m for m in choices if m['text']=='A269')
        last['text']='B269'
        out=save(raw,last)
        texts=[m['text'] for m in models(out)[1]]
        self.assertEqual(len(texts),270)
        self.assertEqual(texts.count('B269'),1)
        self.assertEqual(texts.count('A000'),1)
        self.assertNotIn('A269',texts)

    def test_suppressed_glyph_requires_three_independent_sources(self):
        e=dict(flowScope=dict(at=11,end=30),flowGroup=11,at=20,flowText="A-B",
               semanticScopes=[dict(at=19,end=21,count=1)],actualText="-")
        o=dict(text="",renderMode=0,bounds=[10,10,13,11])
        self.assertTrue(omitted_owned_glyph(e,o,"-"))
        self.assertTrue(omitted_owned_glyph(e,o,"\xad"))
        soft={**e,'actualText':'\xad','flowText':'\xad\xad'}
        self.assertTrue(omitted_owned_glyph(soft,o,'\xad'))
        self.assertFalse(omitted_owned_glyph(soft,o,'-'))
        self.assertFalse(omitted_owned_glyph(soft,{**o,'bounds':[10,10,10,11]},'\xad'))
        self.assertFalse(omitted_owned_glyph({**soft,'flowText':'--'},o,'\xad'))
        for c in ('\u200b','\u200d','\u202e','\x00'):
            self.assertFalse(omitted_owned_glyph({**e,'actualText':c,'flowText':c},o,c))
        hidden={**o,'bounds':[10,10,10,10]}
        legacy={**e,'actualText':'\x11','flowText':'x\x11'}
        self.assertTrue(omitted_owned_glyph(legacy,o,'\x11'))
        self.assertFalse(omitted_owned_glyph(legacy,hidden,'\x11'))
        self.assertFalse(omitted_owned_glyph(legacy,o,'\x12'))
        for c in ('\xa0\x81','\x9b'):
            gap={**e,'actualText':c,'flowText':'x'+c+'y'}
            self.assertTrue(omitted_owned_glyph(gap,hidden,'\xa0'))
            self.assertFalse(omitted_owned_glyph(gap,o,' '))
            self.assertFalse(omitted_owned_glyph(gap,hidden,'x'))
            self.assertFalse(omitted_owned_glyph({**gap,'flowText':'xy'},hidden,' '))
        self.assertFalse(omitted_owned_glyph(e,o,"+"))
        for override in [dict(flowScope=None),dict(flowGroup=3),dict(flowText="ABC"),
                         dict(semanticScopes=[]),dict(at=35)]:
            self.assertFalse(omitted_owned_glyph({**e,**override},o,"-"))
        self.assertFalse(omitted_owned_glyph(e,{**o,'renderMode':3},"-"))
        self.assertTrue(actual_ligature({**e,'actualText':'fi'},{'text':'fi'},'ﬁ'))
        self.assertFalse(actual_ligature({**e,'actualText':'fi'},{'text':'fi'},'fi'))

    def test_table_rectangle_index_agrees_with_original_queries(self):
        with fitz.open() as doc:
            page=doc.new_page(width=380,height=480)
            for i in range(9):
                page.insert_text((20,34+33*i),'Row %d \\ test @ £'%i,fontsize=9+i)
            page.insert_text((284,355),'Quarter turn',rotate=90)
            page.insert_text((45,392),'字形范围',fontname='china-s')
            getter=_text_boxes(page)
            rng=random.Random(34851)
            for tp in (page.get_textpage(),page.get_textpage(clip=fitz.Rect(10,20,320,340))):
                for i in range(38):
                    x,y=rng.randrange(300),rng.randrange(390)
                    rect=fitz.Rect(x,y,x+rng.randrange(1,100),y+rng.randrange(1,180))
                    self.assertEqual(page.get_textbox(rect,textpage=tp),getter(rect,textpage=tp))

if __name__=='__main__':
    unittest.main()
