"""Dense edit layers, shared CID data, CFF geometry and table hit tests."""
import base64
import io
from pathlib import Path
import random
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
