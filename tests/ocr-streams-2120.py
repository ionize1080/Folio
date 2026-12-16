"""Preserve image palettes, opaque streams, and exact page ink across OCR edits."""
import base64
import io
from pathlib import Path
import sys
import unittest

import fitz
import pikepdf as p
import pypdfium2 as pp
from pypdf import PdfReader

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'native'))
import worker


def fixture():
    with p.new() as pdf:
        page=pdf.add_blank_page(page_size=(200,240))
        image=pdf.make_stream(b'\0\1\0\1')
        image.Type=p.Name.XObject
        image.Subtype=p.Name.Image
        image.Width=2
        image.Height=2
        image.BitsPerComponent=8
        image.ColorSpace=p.Array([p.Name.Indexed,p.Name.DeviceRGB,1,p.String(b'\xff\0\0\0\0\xff')])
        page.Resources=p.Dictionary(XObject=p.Dictionary(Chart=image))
        page.Contents=pdf.make_stream(
            b'0.93725490196 0.1019607843 0.02352941176 rg\n'
            b'12.99999999 9.123456789 80 36 re f\n'
            b'q 160 0 0 110 20 70 cm /Chart Do Q\n')
        pdf.attachments['preserve.dat']=b'bytes /DeviceRGB\0'+b'1 <abcdef> \0\xff\n'
        out=io.BytesIO()
        pdf.save(out,compress_streams=False,min_version='1.7')
        return out.getvalue()


def apply(raw,text,insert=False):
    args=dict(command='apply',bytes=base64.b64encode(raw).decode(),edits=[])
    if insert:
        args['edits']=[dict(type='text',page=1,text=text,size=9,matrix=[1,0,0,1,25,210])]
    else:
        args['ocr']=[dict(text=text,page=1,confidence=1,quad=[[20,120],[150,120],[150,90],[20,90]])]
    return base64.b64decode(worker.run(args)['bytes'])


def ink(raw):
    with fitz.open(stream=raw,filetype='pdf') as doc:
        mu=doc[0].get_pixmap(matrix=fitz.Matrix(2,2)).samples
    with pp.PdfDocument(raw) as doc:
        page=doc[0]
        bm=page.render(scale=2)
        data=bytes(bm.buffer)
        bm.close()
        page.close()
    return mu,data


class PreserveOCR(unittest.TestCase):
    def test_legacy_font_and_resource_names_keep_their_bytes(self):
        # The same visible font name uses GBK and UTF-8 on one page. Readers
        # use the original bytes to choose a CJK fallback for WinAnsi fonts.
        gbk=b'/\xcb\xce\xcc\xe5'
        utf='/宋体'.encode('utf-8')
        with p.new() as pdf:
            page=pdf.add_blank_page(page_size=(200,240))
            resources=p.Object.parse(b"""<< /Font <<
                /TT0 << /Type /Font /Subtype /TrueType /BaseFont /#CB#CE#CC#E5 /Encoding /WinAnsiEncoding >>
                /TT1 << /Type /Font /Subtype /TrueType /BaseFont /#e5#ae#8b#e4#bd#93 /Encoding /WinAnsiEncoding >>
            >> /Properties << /#cb#ce#cc#e5 << /A [/#CB#CE#CC#E5 /#FF#23#BE] >> >> >>""")
            resources.Font.TT0=pdf.make_indirect(resources.Font.TT0)
            page.Resources=resources
            page.Contents=pdf.make_stream(b'BT /TT0 18 Tf 45 185 Td <C4BFC2BC> Tj ET')
            output=io.BytesIO()
            pdf.save(output)
            raw=output.getvalue()
        original=ink(raw)
        for label in ('Initial','Updated'):
            raw=apply(raw,label)
            with p.open(io.BytesIO(raw),attempt_recovery=False) as pdf:
                res=pdf.pages[0].Resources
                self.assertEqual(bytes(res.Font.TT0.BaseFont),gbk)
                self.assertEqual(bytes(res.Font.TT1.BaseFont),utf)
                self.assertEqual([bytes(x) for x in res.Properties[gbk].A],[gbk,b'/\xff#\xbe'])
            self.assertEqual(ink(raw),original)

    def test_ocr_unicode_selection_and_shared_font(self):
        with fitz.open() as doc:
            for _ in range(5):doc.new_page(width=240,height=280)
            raw=doc.tobytes()
        lines=['星空 🌌 2026','中文扩展字 𠀋','Pi π 3.14','Café 123','東京 456']
        blocks=[dict(page=i,text=text,quad=[[20,220],[220,220],[220,200],[20,200]],confidence=1)
                for i,text in enumerate(lines,1)]
        out=worker.run(dict(command='apply',bytes=base64.b64encode(raw).decode(),ocr=blocks))
        saved=base64.b64decode(out['bytes'])
        self.assertLess(len(saved)-len(raw),25000)
        refs=set()
        with p.open(io.BytesIO(saved))as pdf:
            for page in pdf.pages:
                layer=next(v for v in page.Resources.XObject.values() if v.get('/FolioOCRVersion')==1)
                refs.add(layer.Resources.Font.OCR1.objgen)
                self.assertIn(b'3 Tr',layer.read_bytes())
        self.assertEqual(len(refs),1)
        with fitz.open(stream=saved,filetype='pdf') as mu,pp.PdfDocument(saved) as pdf:
            for i,text in enumerate(lines):
                self.assertEqual(mu[i].get_text().strip(),text)
                page=pdf[i]
                tp=page.get_textpage()
                self.assertEqual(tp.get_text_range(),text)
                left,bottom,_,top=tp.get_charbox(0)
                right=tp.get_charbox(tp.count_chars()-1)[2]
                for actual,expected in zip((left,bottom,right,top),(20,200,220,220)):
                    self.assertAlmostEqual(actual,expected,delta=.5)
                tp.close()
                page.close()
        # A visible edit still needs a real face. Invalid Unicode must not
        # quietly become a replacement glyph in either kind of text.
        with self.assertRaisesRegex(ValueError,'字体未覆盖'):apply(raw,'🌌',insert=True)
        for bad in ('\0','\ud800','\U0010ffff'):
            with self.assertRaises(ValueError):apply(raw,bad)

    def test_nul_after_name_is_whitespace_and_binary_data_is_not_rewritten(self):
        raw=fixture()
        self.assertIn(b'/DeviceRGB 1',raw)
        raw=raw.replace(b'/DeviceRGB 1',b'/DeviceRGB\0'+b'1')
        saved=apply(raw,'Searchable 36')
        self.assertEqual(ink(raw),ink(saved))
        with p.open(io.BytesIO(saved),attempt_recovery=False) as pdf:
            x=pdf.pages[0].Resources.XObject.Chart
            self.assertEqual(list(x.ColorSpace)[:3],[p.Name.Indexed,p.Name.DeviceRGB,1])
            self.assertEqual(x.read_bytes(),b'\0\1\0\1')
            self.assertEqual(pdf.attachments['preserve.dat'].get_file().read_bytes(),
                             b'bytes /DeviceRGB\0'+b'1 <abcdef> \0\xff\n')
        with fitz.open(stream=saved,filetype='pdf') as d:
            self.assertIn('Searchable 36',d[0].get_text())

    def test_repeated_ocr_leaves_original_color_commands_byte_exact(self):
        raw=fixture()
        original=PdfReader(io.BytesIO(raw)).pages[0]['/Contents'].get_data()
        painted=ink(raw)
        for i in range(3):
            raw=apply(raw,'Revision '+str(i))
            page=PdfReader(io.BytesIO(raw)).pages[0]
            contents=[ref.get_object().get_data() for ref in page['/Contents']]
            self.assertEqual(len(contents),3)
            self.assertEqual(contents[1],original)
            self.assertEqual(ink(raw),painted)
            with fitz.open(stream=raw,filetype='pdf') as doc:
                self.assertEqual(doc[0].get_text().strip(),'Revision '+str(i))

    def test_opaque_form_does_not_hide_sibling_paragraph_after_saving(self):
        with p.new() as pdf:
            page=pdf.add_blank_page(page_size=(200,240))
            form=pdf.make_stream(b'opaque-data',Type=p.Name.XObject,
                                 Subtype=p.Name.Form,BBox=[0,0,10,10],Resources=p.Dictionary())
            form.Filter=p.Name('/VendorCodec')
            page.Resources=p.Dictionary(XObject=p.Dictionary(Unknown=form))
            page.Contents=pdf.make_stream(b'q /Unknown Do Q q /Unknown Do Q')
            out=io.BytesIO()
            pdf.save(out,stream_decode_level=p.StreamDecodeLevel.none)
        raw=apply(out.getvalue(),'New paragraph',insert=True)
        for i in range(2):
            info=worker.run(dict(command='inspect',bytes=base64.b64encode(raw).decode(),page=1))
            text=[o for o in info['objects'] if o.get('flowEditable')]
            self.assertEqual(''.join(o['text'] for o in text),'New paragraph')
            with p.open(io.BytesIO(raw)) as pdf:
                page=pdf.pages[0]
                form=page.Resources.XObject.Unknown
                self.assertEqual(str(form.Filter),'/VendorCodec')
                self.assertEqual(form.read_raw_bytes(),b'opaque-data')
                self.assertEqual(sum(str(op.operator)=='Do' and str(op.operands[0])=='/Unknown'
                                     for op in p.parse_content_stream(page)),2)
            raw=apply(raw,'Revision '+str(i))

    def test_unrelated_addition_precedes_opaque_stream_without_decoding_it(self):
        # An unrecognized filter is left uninterpreted. A reader that stops at
        # this stream can still see the independently added text.
        with p.new() as pdf:
            page=pdf.add_blank_page(page_size=(200,240))
            page.Contents=pdf.make_stream(b'opaque-source')
            page.Contents.Filter=p.Name('/VendorCodec')
            out=io.BytesIO()
            pdf.save(out,force_version='1.3',stream_decode_level=p.StreamDecodeLevel.none)
        raw=apply(out.getvalue(),'Added 24',insert=True)
        for i in range(2):
            raw=apply(raw,'Tag '+str(i))
        with p.open(io.BytesIO(raw)) as pdf:
            streams=pdf.pages[0].Contents
            self.assertEqual(len(streams),3)
            self.assertEqual(str(streams[-1].Filter),'/VendorCodec')
            self.assertEqual(streams[-1].read_raw_bytes(),b'opaque-source')
        with pp.PdfDocument(raw) as pdf:
            page=pdf[0]
            tp=page.get_textpage()
            text=tp.get_text_range()
            tp.close()
            page.close()
        self.assertIn('Added 24',text)
        self.assertIn('Tag 1',text)
        self.assertNotIn('Tag 0',text)

if __name__=='__main__':
    unittest.main()
