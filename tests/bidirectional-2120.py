"""Bidirectional paragraph edits, glyph geometry and searchable OCR layers."""
import base64
import io
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'native'), str(ROOT/'tests')]
import fitz
import pikepdf
import worker
from bidi_text import levels, runs, restore_run, attach_marks, verified_mark, visual_order
from p8_helpers import models, save, pixels
from story import layout


def paragraph(text, y=96, size=18, **options):
    return dict(text=text, pageWidth=486, pageHeight=480, size=size, lineHeight=1.35,
                align='right', direction='rtl', directionSupported=True, layoutMode='reflow',
                color='#183B4B', frame=dict(x=44, y=y, width=398, height=46), **options)


def blank():
    with fitz.open() as doc:
        page=doc.new_page(width=486,height=480)
        page.insert_text((44,45),'FIELD GUIDE     /     07',fontsize=10,color=(.06,.42,.38))
        page.insert_text((44,78),'Travel notes',fontsize=24,fontname='hebo',color=(.09,.23,.29))
        page.draw_line((44,86),(442,86),color=(.18,.50,.47))
        page.insert_text((44,394),'REFERENCE    /    CAIRO    -    2026',
                         fontsize=9,color=(.06,.42,.38))
        return doc.tobytes()


def fixture():
    raw=blank()
    edits=[]
    for model in (paragraph('مرحبا بالعالم',105,22),paragraph('دليل السفر 2026',159),
                  paragraph('שלום (1) 2026',213),paragraph('نسخة PDF 2.0',267)):
        result=layout(model)
        assert result['mappingComplete'] and not result['overflow']
        edits.append(dict(type='flow',page=1,sources=[],model=model,fragment=result['fragment']))
    return base64.b64decode(worker.run(dict(command='apply',bytes=base64.b64encode(raw).decode(),
                                             edits=edits))['bytes'])


def flow(raw, text):
    candidates=models(raw)[1]
    selected=[m for m in candidates if m['text']==text]
    if len(selected)!=1:
        raise AssertionError((text, [m['text'] for m in candidates]))
    return selected[0]


class Bidirectional(unittest.TestCase):
    def test_identity_cid_recovery_needs_same_program_and_unequivocal_mapping(self):
        from p8_helpers import inspect
        face=str(ROOT/'native/fonts/DejaVuSans.ttf')
        letters='אבג'
        with fitz.open() as doc:
            pg=doc.new_page(width=320,height=170)
            pg.insert_text((35,80),letters[::-1],fontname='Text',fontfile=face,fontsize=18)
            original=doc.tobytes()
        def data(alt,replace_program=False):
            with pikepdf.open(io.BytesIO(original)) as pdf:
                fonts=pdf.pages[0].Resources.Font
                source=fonts.Text
                font=fitz.Font(fontfile=face)
                def mapping(value):
                    lines=['begincmap','1 begincodespacerange','<0000> <FFFF>',
                           'endcodespacerange','3 beginbfchar']
                    lines.extend(f'<{font.has_glyph(ord(c)):04X}> <{ord(ch):04X}>'
                                 for c,ch in zip(letters,value))
                    return pdf.make_stream(('\n'.join([*lines,'endbfchar','endcmap'])+'\n').encode())
                source.ToUnicode=mapping('א\ufffdג')
                for i,value in enumerate(alt):
                    sibling=pdf.make_indirect(pikepdf.Dictionary(dict(source)))
                    sibling.ToUnicode=mapping(value)
                    if replace_program:
                        kid=pikepdf.Dictionary(dict(source.DescendantFonts[0]))
                        fd=pikepdf.Dictionary(dict(kid.FontDescriptor))
                        fd.FontFile2=pdf.make_stream(fd.FontFile2.read_bytes()+b'\x00')
                        kid.FontDescriptor=fd
                        sibling.DescendantFonts=[kid]
                    fonts['/Label'+str(i)]=sibling
                out=io.BytesIO()
                pdf.save(out)
                return out.getvalue()
        raw=data([letters])
        source=inspect(raw)['objects'][0]
        self.assertTrue(source['recoveredCID'])
        self.assertEqual(source['text'],letters)
        for alt,other in (([],False),([letters],True),([letters,'אדג'],False),(['זבג'],False)):
            unresolved=inspect(data(alt,other))['objects'][0]
            self.assertFalse(unresolved.get('recoveredCID'))
            self.assertIn('\ufffd',unresolved['text'])
            self.assertEqual(unresolved['signature'],source['signature'])
        with self.assertRaisesRegex(ValueError,'无法识别'):
            layout(paragraph('א\ufffdג',sources=[{'index':0}]))

    def test_one_combining_mark_with_two_source_objects(self):
        base=dict(index=1,flowEditable=True,textGroup=2,size=11,matrix=[1,0,0,1,10,60],
                  bounds=[10,59,18,70],text='ّك',
                  glyphs=[dict(text=c,originX=10,baseline=30) for c in 'ّك'])
        self.assertFalse(verified_mark(base,'كّ','س'))
        self.assertTrue(verified_mark(base,'كّ','ك'))
        mark=dict(index=0,flowEditable=True,textGroup=2,size=11,matrix=[1,0,0,1,12,63],
                  bounds=[12,70,16,73],text='ّ',glyphs=[dict(text='ّ',originX=12,baseline=27)])
        attach_marks([mark,base])
        self.assertEqual(base['text']+mark['text'],'كّ')
        self.assertEqual(mark['rtlBase'],1)
        self.assertEqual(base['rtlMark'],0)
        model=dict(direction='rtl',writingMode='horizontal-tb')
        sources=[dict(index=1),dict(index=0)]
        self.assertTrue(visual_order(sources,[mark,base],model))
        self.assertFalse(visual_order(list(reversed(sources)),[mark,base],model))

    def test_cluster_with_multiple_accents_and_lam_alef(self):
        for letters, accents in [('\u0644', '\u0651\u064c'), ('\u0644\u0627', '\u064b')]:
            actual = letters + accents
            base = dict(index=1, flowEditable=True, textGroup=2, size=11, matrix=[1,0,0,1,10,60],
                        bounds=[10,59,18,70], text=accents + letters,
                        glyphs=[dict(text=c, originX=10, baseline=30) for c in accents + letters])
            mark = dict(index=0, flowEditable=True, textGroup=2, size=11, matrix=[1,0,0,1,12,63],
                        bounds=[12,70,16,73], text=accents[-1],
                        glyphs=[dict(text=accents[-1], originX=12, baseline=27)])
            self.assertFalse(verified_mark(base, actual, 'س'))
            self.assertFalse(verified_mark(base, actual[:-1] + '\u064e', letters))
            base['glyphs'][0]['originX'] += 2
            self.assertFalse(verified_mark(base, actual, letters))
            base['glyphs'][0]['originX'] -= 2
            self.assertTrue(verified_mark(base, actual, letters))
            attach_marks([mark, base])
            self.assertNotIn('rtlBase', mark)
            attach_marks([mark, base], verified={1})
            self.assertEqual(mark['rtlBase'], 1)
            self.assertEqual(base['text'] + mark['text'], actual)
            self.assertNotIn('glyphs', base)

    def test_combining_mark_at_an_identical_physical_origin(self):
        accent, letter = '\u064b', '\u0627'
        value = '\u0628' + accent + letter
        mapped = [dict(at=2), dict(at=4)]
        for decoded, offset, group, linked in [
                (letter + accent, 0, 2, True), ('\u0628' + accent, 0, 2, False),
                (letter + accent, .4, 2, False), (letter + accent, 0, 3, False)]:
            base = dict(index=1, flowEditable=True, textGroup=group, size=11, matrix=[1,0,0,1,10,60],
                        bounds=[10,59,25,70], text=value,
                        glyphs=[dict(text=c, originX=x, baseline=30)
                                for c,x in zip(value, [17,10+offset,10])])
            mark = dict(index=0, flowEditable=True, textGroup=2, size=11, matrix=[1,0,0,1,12,63],
                        bounds=[12,70,16,73], text=accent, glyphs=[
                            dict(text=accent, originX=12, baseline=27)])
            attach_marks([mark, base], mapped=mapped, decoded_runs={4:decoded + '\u0628'})
            self.assertEqual('rtlBase' in mark, linked)
            self.assertEqual(base['text'], '\u0628' + letter if linked else value)
            self.assertEqual(''.join(g['text'] for g in base['glyphs']), base['text'])

    def test_verified_visual_order_and_paired_punctuation(self):
        physical=')גבא( ד'
        letters=dict(matrix=[1,0,0,1,10,50],text=physical,glyphs=[
            dict(text=c,originX=10+i*7,baseline=50) for i,c in enumerate(physical)])
        restore_run({},letters,physical)
        self.assertEqual(letters['text'],'ד (אבג)')
        self.assertEqual(letters['glyphs'][0]['originX'],52)
        repeated='אב  גד'
        obj=dict(matrix=[1,0,0,1,10,50],text='דג בא',glyphs=[
            dict(text=c,originX=10+i*7,baseline=50) for i,c in enumerate('דג בא')])
        restore_run({'flowDirection':'rtl','flowScope':{'count':1}},obj,repeated)
        self.assertEqual(obj['text'],repeated)
        self.assertEqual(''.join(g['text'] for g in obj['glyphs']),'אבגד')

    def test_order_and_surrogates(self):
        text='مرحبا 123 🌌 مساء'
        self.assertEqual(len(levels(text)),len(text.encode('utf-16-le'))//2)
        self.assertEqual(runs(text),[[0,6,1,2],[6,9,2,1],[9,16,1,0]])
        self.assertEqual(runs(''),[])
        self.assertEqual(runs('שלום 123'),[[0,5,1,1],[5,8,2,0]])

    def test_shape_and_map_uses_logical_text_without_changing_advances(self):
        for value in ('مرحبا بالعالم','لاعب اللغة العربية','كِيرِيبَاس','שלום עולם','غدًا!',
                      'كل\u0651\u064c من', 'نتمت\u0651\u064eع بالقراءة'):
            with self.subTest(value=value):
                res=layout(paragraph(value))
                self.assertTrue(res['mappingComplete'])
                self.assertFalse(res['overflow'])
                self.assertTrue(res['glyphs'][0]['rtl'])
                self.assertGreater(res['glyphs'][0]['x'],res['glyphs'][-1]['x'])
                with fitz.open(stream=base64.b64decode(res['fragment']),filetype='pdf') as doc:
                    self.assertEqual(doc[0].get_text().strip(),value)
                    codes=[(cp,gid) for span in doc[0].get_texttrace() for cp,gid,*_ in span['chars']]
                    self.assertNotIn(0,[gid for _,gid in codes])
                    if value.startswith('لاعب'):
                        self.assertIn((ord('ا'),-1),codes) # One painted lam-alef, two scalars.
        model=paragraph('שלום (1) 2026')
        glyphs=layout(model)['glyphs']
        digits=[g for g in glyphs if g['start']>=9]
        self.assertEqual(len(digits),4)
        self.assertTrue(all(not g['rtl'] for g in digits))
        self.assertLess(digits[0]['x'],digits[-1]['x'])
        self.assertLess(digits[-1]['x'],glyphs[0]['x'])
        self.assertAlmostEqual(glyphs[0]['x']+glyphs[0]['w'],442,delta=.2)
        left=layout(dict(model,align='left'))
        self.assertAlmostEqual(min(g['x'] for g in left['glyphs']),44,delta=.2)

    def test_repeated_edit_keeps_mixed_runs_frame_and_original_neighbours(self):
        raw=fixture()
        original=pixels(raw,clip=(0,0,486,89))
        for i in range(3):
            before='دليل السفر '+str(2026+i)
            item=flow(raw,before)
            self.assertEqual(item['direction'],'rtl')
            self.assertTrue(item['directionSupported'])
            self.assertEqual(item['align'],'right')
            self.assertEqual(item['frame'],paragraph(before,159)['frame'])
            self.assertAlmostEqual(item['lineHeight'],1.35)
            item['text']='دليل السفر '+str(2027+i)
            raw=save(raw,item)
            self.assertEqual(pixels(raw,clip=(0,0,486,89)),original)
        all_text=[m['text'] for m in models(raw)[1]]
        for text in ('دليل السفر 2029','مرحبا بالعالم','שלום (1) 2026','نسخة PDF 2.0'):
            self.assertEqual(all_text.count(text),1)
        self.assertNotIn('دليل السفر 2026',all_text)
        with pikepdf.open(io.BytesIO(raw)) as pdf:
            self.assertNotIn('/ViewerPreferences',pdf.Root)

    def test_ambiguous_show_does_not_acquire_new_ownership(self):
        source=dict(text='בא',matrix=[1,0,0,1,20,25],signature='same',
                    glyphs=[dict(text='ב',originX=10,baseline=15),
                            dict(text='א',originX=20,baseline=15)])
        for decoded in ('אב7','מב','גד'):
            obj=dict(source)
            restore_run({},obj,decoded)
            self.assertEqual(obj,source)
        restore_run({},source,'אב')
        self.assertEqual(source['text'],'אב')
        self.assertEqual(source['glyphs'][0]['originX'],20)
        self.assertEqual(source['signature'],'same')

    def test_ocr_rtl_order_and_geometry_do_not_change_visible_ink(self):
        for label in ('مرحبا بالعالم','שלום עולם','שלום (1) 2026','نسخة PDF 2.0'):
            with self.subTest(label=label):
                raw=blank()
                ink=pixels(raw)
                for value in ('قبل',label):
                    raw=base64.b64decode(worker.run(dict(command='apply',edits=[],
                        bytes=base64.b64encode(raw).decode(),ocr=[dict(page=1,text=value,confidence=1,
                        quad=[[128,260],[340,260],[340,234],[128,234]])]))['bytes'])
                self.assertEqual(pixels(raw),ink)
                with fitz.open(stream=raw,filetype='pdf') as doc:
                    text=doc[0].get_text().replace('\n','').replace(' ','')
                    self.assertIn(label.replace(' ',''),text)
                    self.assertNotIn('قبل',text)
                    spans=[s for s in doc[0].get_texttrace() if s['type']==3]
                    self.assertTrue(spans)
                    self.assertAlmostEqual(min(s['bbox'][0] for s in spans),128,delta=.15)
                    self.assertAlmostEqual(max(s['bbox'][2] for s in spans),340,delta=.15)


if __name__=='__main__':
    if len(sys.argv)==3 and sys.argv[1]=='--fixture':
        Path(sys.argv[2]).write_bytes(fixture())
    else:
        unittest.main()
