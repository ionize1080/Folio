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
