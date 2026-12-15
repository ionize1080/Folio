"""Generated editing cases for slot identity, tracking and save/reopen accuracy."""
import base64
import copy
import io
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'native'), str(ROOT/'native/vendor'), str(ROOT/'tests')]
import fitz
from pypdf import PdfReader, PdfWriter
from pypdf.generic import ArrayObject, ByteStringObject, ContentStream, FloatObject, NameObject

from content import check_editable, map_objects
from editing_corpus_helper_260 import edited
from font_match import load_font
from original_layout import _edit_mapping, render
from original_patch import correction
from p8_helpers import dump, models, pixels, save
from story import layout
from text_advance import _standard_widths, font_metrics


def fixture(rows, font='cour'):
    with fitz.open() as doc:
        page = doc.new_page(width=420, height=240)
        for i, text in enumerate(rows):
            page.insert_text((45, 65+i*18), text, fontsize=13, fontname=font)
        page.insert_text((45, 160), 'Untouched neighbor')
        doc.new_page(width=420, height=240).insert_text((45, 60), 'Other page')
        raw = doc.tobytes()
    return raw, next(m for m in models(raw)[1] if m['text'] == '\n'.join(rows))


def chars(raw):
    with fitz.open(stream=raw, filetype='pdf') as doc:
        return [(chr(c[0]), *c[2], span['color']) for span in doc[0].get_texttrace()
                for c in span['chars'] if c[2][1] < 120]


class EditorPrecision(unittest.TestCase):
    def test_subset_cmap_without_an_outline_uses_the_visible_fallback(self):
        with fitz.open() as doc:
            page = doc.new_page(width=210, height=125)
            page.insert_font(fontname="Test", fontfile=str(ROOT/"native/fonts/DejaVuSans.ttf"))
            page.insert_text((25,75),"1",fontsize=24,fontname="Test")
            doc.subset_fonts()
            raw = doc.tobytes()
        info, group = models(raw)
        model = group[0]
        self.assertEqual(model["runs"][0]["fontResolution"],"embedded")
        self.assertNotIn(ord("2"),load_font(model["fontKey"])["coverage"])
        model["text"] = "2"
        page = PdfReader(io.BytesIO(raw)).pages[0]
        desc = info["objects"]
        mapped = check_editable(page,desc)
        stream, _ = map_objects(page)
        self.assertIsNone(correction(page,stream,mapped[0],desc[0],
                                      dict(model=model,sources=model["sources"])))
        saved = save(raw,model)
        reopened, group = models(saved)
        self.assertEqual([m["text"] for m in group],["2"])
        glyph = next(o for o in reopened["objects"] if o.get("text")=="2")
        x0,y0,x1,y1 = glyph["bounds"]
        self.assertGreater((x1-x0)*(y1-y0),30)
        with fitz.open(stream=saved,filetype="pdf") as pdf:
            self.assertEqual(pdf[0].get_text().strip(),"2")
            self.assertLess(min(pdf[0].get_pixmap().samples),100)

    def test_omitted_microtext_needs_independent_semantic_evidence(self):
        from content import omitted_microtext
        entry = dict(flowGroup=0,flowText="W-2",actualText="-",semanticScopes=[dict(count=1)])
        obj = dict(text="",bounds=[151,34,151.1,34.08])
        self.assertTrue(omitted_microtext(entry,obj,"-"))
        for update in (dict(flowGroup=None),dict(flowText="W2"),dict(actualText="+"),
                       dict(actualText=""),dict(semanticScopes=[dict(count=2)])):
            self.assertFalse(omitted_microtext({**entry,**update},obj,"-"))
        for update in (dict(text="x"),dict(bounds=[]),dict(bounds=[0,0,0,0]),dict(bounds=[0,0,.7,.1])):
            self.assertFalse(omitted_microtext(entry,{**obj,**update},"-"))
        self.assertFalse(omitted_microtext(entry,obj,"+"))

    def test_local_digit_edits_keep_the_identity_of_duplicate_glyphs(self):
        old = '0'*12000
        with patch('difflib.SequenceMatcher', side_effect=AssertionError('global diff')):
            mapping, start, end = _edit_mapping(old, old[:4000]+'1'+old[4001:])
            self.assertEqual((start, end), (4000, 4001))
            self.assertEqual(mapping, [*range(4000), None, *range(4001, len(old))])
            mapping, start, end = _edit_mapping(old, old[:2000]+'1'+old[2000:])
            self.assertEqual((start, end), (2000, 2000))
            self.assertEqual(mapping[1999:2002], [1999, None, 2000])
            self.assertEqual(_edit_mapping('甲乙丙丁','甲丁'), ([0,3],1,3))
        # Preserve an unchanged island across two edits of different lengths.
        self.assertEqual(_edit_mapping('ABCDEF','AXXCDYF')[0], [0,None,None,2,3,None,5])

    def test_selected_tracking_and_color_survive_native_correction(self):
        raw, model = fixture(['00000010'])
        for replacement in ('00000010', '00000011'):
            with self.subTest(replacement=replacement):
                m = copy.deepcopy(model)
                m.update(text=replacement, allowOverflow=True)
                run = m['runs'][0]
                m['runs'] = [dict(run,end=1), dict(run,start=1,end=4,charSpacing=1.5,color='#cc0000'),
                             dict(run,start=4)]
                result = layout(m)
                self.assertTrue(result['mappingComplete'])
                self.assertTrue(result['frameOverset'])
                self.assertEqual(result['layoutMode'], '局部行重排')
                saved = save(raw,m,result=result)
                source = chars(raw)
                for data in (base64.b64decode(result['fragment']), saved):
                    painted = chars(data)
                    self.assertEqual(''.join(c[0] for c in painted), replacement)
                    for i, (_, x, y, color) in enumerate(painted):
                        self.assertAlmostEqual(x,source[i][1]+1.5*max(0,min(i-1,3)),delta=.002)
                        self.assertAlmostEqual(y,source[i][2],delta=.002)
                        self.assertAlmostEqual(color[0],.8 if 1<=i<4 else 0,delta=.001)
                self.assertEqual(pixels(saved,1),pixels(raw,1))
                self.assertEqual(pixels(saved,clip=fitz.Rect(0,140,420,190)),
                                 pixels(raw,clip=fitz.Rect(0,140,420,190)))
                self.assertIn(replacement, [m['text'] for m in models(saved)[1]])

    def test_same_length_patch_must_respect_a_different_script_font(self):
        raw,m = fixture(['00000010'])
        m['text'] = '00000011'
        writer = PdfWriter()
        page = writer.add_page(PdfReader(io.BytesIO(raw)).pages[0])
        objects = models(raw)[0]['objects']
        mapped = check_editable(page,objects)
        stream,_ = map_objects(page)
        index = m['sources'][0]['index']
        def native_patch():
            return correction(page,stream,mapped[index],objects[index],dict(model=m,sources=m['sources']))
        self.assertIsNotNone(native_patch())
        for change in (dict(latinFontKey='f'*32), dict(charSpacing=.4), dict(horizontalScale=95)):
            previous = m['runs'][0]
            m['runs'] = [{**previous, **change}]
            self.assertIsNone(native_patch())
            m['runs'] = [previous]

    def test_negative_advance_cannot_reverse_text(self):
        _,m = fixture(['123456'])
        m['runs'][0]['charSpacing'] = -10
        with self.assertRaisesRegex(ValueError,'负字距'):
            layout(m)

    def test_hard_break_preserves_fallback_offsets_and_input_model(self):
        _,m = fixture(['000000 ', '000010'])
        m['softBreaks'] = []
        m['text'] = m['text'][:-1]+'2'
        snapshot = copy.deepcopy(m)
        font = load_font(m['fontKey'])
        subset = dict(font,coverage=font['coverage']-{ord('2')})
        replacement = dict(font,match='same-name',confidence=1)
        with patch('font_match.load_font',return_value=subset), patch('font_similarity.fallback',return_value=replacement):
            result = render(m)
        self.assertEqual(m,snapshot)
        self.assertEqual(result['fallbackCount'],1)
        detail = result['fallbackDetails'][0]
        self.assertEqual(m['text'][detail['start']:detail['end']], '2')
        self.assertEqual([g['start'] for g in result['glyphs']],list(range(len(m['text']))))

    def test_cross_wrap_delete_keeps_source_baselines_only_for_soft_wraps(self):
        raw,m = fixture(['ABCABC ', 'ABCD'], font='helv')
        self.assertEqual(m['originalLayout']['softBreaks'],[7])
        changed = edited(m, 'ABCABD')
        result = layout(changed)
        self.assertEqual(result['layoutMode'],'局部行重排')
        self.assertEqual([g['originX'] for g in result['glyphs'][:5]],
                         [g['originX'] for g in m['originalLayout']['glyphs'][:5]])
        saved = save(raw,changed,result=result)
        self.assertIn('ABCABD',[v['text'] for v in models(saved)[1]])
        self.assertEqual(pixels(raw,1),pixels(saved,1))
        changed['originalLayout']['softBreaks'] = []
        self.assertIsNone(render(changed))

    def test_native_patch_batches_codes_without_losing_original_kerning(self):
        raw,_ = fixture(['00000010'])
        writer = PdfWriter()
        page = writer.add_page(PdfReader(io.BytesIO(raw)).pages[0])
        stream = ContentStream(page.get_contents(),writer)
        at = next(i for i,(_,op) in enumerate(stream.operations) if op==b'TJ')
        stream.operations[at] = ([ArrayObject([ByteStringObject(b'000'),FloatObject(-40),
                                               ByteStringObject(b'00010')])],b'TJ')
        page[NameObject('/Contents')] = writer._add_object(stream)
        raw = dump(writer)
        m = next(m for m in models(raw)[1] if m['text']=='00000010')
        m['text'] = '00000011'
        saved = save(raw,m)
        page = PdfReader(io.BytesIO(saved)).pages[0]
        codes = next(args[0] for args,op in page.get_contents().operations if op==b'TJ')
        self.assertEqual([str(codes[0]),float(codes[1]),str(codes[2])],['000',-40,'00011'])
        self.assertEqual(len(codes),3)
        self.assertEqual([c[1:3] for c in chars(raw)],[c[1:3] for c in chars(saved)])

    def test_standard_width_cache_never_leaks_pdf_specific_overrides(self):
        font = {'/Subtype':'/Type1','/BaseFont':'/Helvetica','/Encoding':'/WinAnsiEncoding'}
        _standard_widths.cache_clear()
        widths = font_metrics(font)[1]
        expected = widths[65]
        widths[65] = 0
        with patch('fitz.Font',side_effect=AssertionError('recomputed a standard table')):
            self.assertEqual(font_metrics(font)[1][65], expected)
        override = {**font,'/Encoding':{'/BaseEncoding':'/WinAnsiEncoding','/Differences':[65,'/i']}}
        self.assertEqual(font_metrics(override)[1][65], widths[ord('i')])
        self.assertEqual(font_metrics(font)[1][65], expected)

    def test_splitting_an_existing_ligature_does_not_overprint_letters(self):
        from generated_cmaps import repair
        with fitz.open() as doc:
            page = doc.new_page(width=350,height=250)
            page.insert_font(fontname='Lig',fontfile=str(ROOT/'native/fonts/DejaVuSans.ttf'))
            page.insert_text((40,60),'ﬁx',fontname='Lig',fontsize=15)
            raw = repair(doc.tobytes(),generated=True)
        model = models(raw)[1][0]
        self.assertEqual(model['text'],'fix')
        a,b = model['originalLayout']['glyphs'][:2]
        self.assertEqual(a['originX'],b['originX'])
        for replacement in ('iix','fix'):
            m = copy.deepcopy(model)
            m.update(text=replacement, allowOverflow=True)
            if replacement == 'fix':
                run = m['runs'][0]
                m['runs'] = [dict(run,end=1,color='#aa0000'),dict(run,start=1)]
            result = layout(m)
            self.assertTrue(result['mappingComplete'])
            saved = save(raw,m,result=result)
            painted = chars(saved)
            self.assertEqual(''.join(c[0] for c in painted),replacement)
            self.assertGreater(painted[1][1]-painted[0][1],3)
            self.assertIn(replacement,[m['text'] for m in models(saved)[1]])

    def test_adjacent_hyphens_keep_exact_positions_in_one_show(self):
        from glyph_writer import GlyphWriter
        _,model = fixture(['ABC--DEF'])
        font = load_font(model['fontKey'])
        with fitz.open() as doc:
            page = doc.new_page(width=320,height=180)
            writer = GlyphWriter(page)
            for x in (30,37.21,80,100):
                writer.add('-','-',font['path'],x,60,12,(0,0,0))
            writer.finish()
            raw = doc.tobytes()
        page = PdfReader(io.BytesIO(raw)).pages[0]
        shows = [op for _,op in page.get_contents().operations if op in (b'TJ',b'Tj')]
        self.assertEqual(shows,[b'TJ',b'Tj',b'Tj'])
        painted = chars(raw)
        self.assertEqual(''.join(c[0] for c in painted),'----')
        for c,x in zip(painted,(30,37.21,80,100)):
            self.assertAlmostEqual(c[1],x,delta=.001)


if __name__ == '__main__':
    unittest.main()
