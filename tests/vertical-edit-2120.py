"""Vertical font displacements, partial styles and second edits on reopening."""
import io
import json
from pathlib import Path
import subprocess
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/'native'),str(ROOT/'native/vendor'),str(ROOT/'tests')]
import fitz
import pikepdf as p
from p8_helpers import models, pixels, save
from vertical_text import _values


def fixture():
    with p.Pdf.new() as doc:
        page = doc.add_blank_page(page_size=(320,290))
        info = p.Dictionary(Registry='Adobe',Ordering='Japan1',Supplement=6)
        desc = doc.make_indirect(p.Dictionary(Type=p.Name.FontDescriptor,
            FontName=p.Name('/ColumnFixture'),Flags=4,Ascent=880,Descent=-120,
            CapHeight=720,ItalicAngle=0,StemV=80,FontBBox=[0,-120,1000,880]))
        fonts = p.Dictionary()
        instructions=[]
        for i, (x, tf, scale, options) in enumerate((
            (52, 30, 1, {'DW':1500}),
            (124, 10, 3, {'W2':[7894, [-1200,400,780]]}),
            (196, 200, .15, {'DW2':[780,-1200]}),
            (268, 30, 1, {'W2':[7894,7894,0,500,880]}),
        )):
            cid=doc.make_indirect(p.Dictionary(Type=p.Name.Font,Subtype=p.Name('/CIDFontType0'),
                BaseFont=p.Name('/ColumnFixture'),CIDSystemInfo=info,FontDescriptor=desc,**options))
            fonts[f'/C{i}']=doc.make_indirect(p.Dictionary(Type=p.Name.Font,
                Subtype=p.Name.Type0,BaseFont=p.Name('/ColumnFixture'),Encoding=p.Name('/UniJIS-UTF16-V'),
                DescendantFonts=[cid]))
            instructions.append(f'q BT /C{i} {tf} Tf {scale} 0 0 {scale} {x} 260 Tm <3042301C3042> Tj ET Q')
        page.obj.Resources=p.Dictionary(Font=fonts)
        page.obj.Contents=doc.make_stream('\n'.join(instructions).encode())
        out=io.BytesIO()
        doc.save(out)
        return out.getvalue()


def columns(raw):
    _, choices=models(raw)
    return sorted(choices,key=lambda m:m['frame']['x'])


def replace(raw, m):
    # Refuse to substitute a generic fragment: this test needs to prove that
    # the writer kept the original Type 0 resource and graphics state.
    return save(raw,m,result={'mappingComplete':True,'fragment':''})


class VerticalEdit(unittest.TestCase):
    def test_sparse_ranges_and_arrays_use_cid_not_unicode_offsets(self):
        read=_values([1,3,240,4,[-2,0,20],9,65535,70],1)
        self.assertEqual([read(n,None) for n in (0,3,4,6,7,65535)],[None,(240,),(-2,),(20,),None,(70,)])
        self.assertRaises(ValueError,_values,[4,[10,20]],3)
        self.assertRaises(ValueError,_values,[9,100,30,20,[3]],1)

    def test_independent_columns_respect_zero_advance_w2_and_text_scale(self):
        ms=columns(fixture())
        self.assertEqual(len(ms),4)
        self.assertEqual([m['text'] for m in ms],['あ〜あ']*4)
        code="""
        import {fastLayout} from './src/fast-layout.mjs';
        let s=''; for await(const data of process.stdin) s+=data;
        const positions=JSON.parse(s).map(m=>fastLayout(m,()=>({width:30})).glyphs
            .map(g=>[g.originX,g.baseline,g.advance]));
        console.log(JSON.stringify(positions));
        """
        values=json.loads(subprocess.check_output(['node','--input-type=module','-e',code],
                         input=json.dumps(ms).encode(),cwd=ROOT))
        for m in ms:
            self.assertAlmostEqual(m['size'],30,places=4)
            self.assertEqual(m['writingMode'],'vertical-rl')
        self.assertAlmostEqual(values[0][0][0],29.5)
        self.assertAlmostEqual(values[1][1][0],112)
        self.assertAlmostEqual(values[1][1][1],83.4)
        self.assertAlmostEqual(values[1][2][1],122.4)
        self.assertAlmostEqual(values[2][1][1],89.4,places=4)
        self.assertAlmostEqual(values[3][1][2],0)
        self.assertAlmostEqual(values[3][1][1],values[3][2][1])

    def test_partial_style_reopens_and_keeps_source_font_across_three_edits(self):
        raw=fixture()
        untouched=pixels(raw,clip=fitz.Rect(155,0,320,290))
        for i,color in enumerate(('#2244aa','#163d33','#811e10')):
            m=columns(raw)[1]
            self.assertEqual(m['text'],'あ〜あ')
            self.assertEqual(m['writingMode'],'vertical-rl')
            if i==0:
                m['runs']=[dict(m['runs'][0],start=j,end=j+1) for j in range(3)]
            self.assertEqual(len(m['runs']),3)
            m['runs'][1].update(color=color,bold=True)
            raw=replace(raw,m)
            self.assertEqual(pixels(raw,clip=fitz.Rect(155,0,320,290)),untouched)
            with fitz.open(stream=raw,filetype='pdf') as doc:
                page=doc[0]
                self.assertEqual(len(page.get_fonts()),4)
                self.assertEqual(page.read_contents().count(b'/FolioColumnInk'),1)
                self.assertEqual(page.read_contents().count(b'/FolioOwnedContent'),1)
            self.assertEqual(columns(raw)[1]['runs'][1]['color'],color)

    def test_repeated_unembedded_kana_can_be_reopened_and_repaired(self):
        raw=fixture()
        for value in ('ああ','あああ','あ〜あ'):
            m=columns(raw)[0]
            m['text']=value
            m['runs'][0]['end']=len(value)
            raw=replace(raw,m)
            self.assertEqual(columns(raw)[0]['text'],value)


if __name__=='__main__':
    unittest.main()
