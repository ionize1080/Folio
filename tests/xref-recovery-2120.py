"""Rebuild damaged xrefs on explicit copy repair. Never guess a content filter."""
from pathlib import Path
import hashlib
import io
import re
import sys
import tempfile
import unittest

import fitz
import pikepdf
import pypdfium2 as pdfium

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'native'))
from qpdf_tools import _rebuild_xref, indexed_edit_source, process


def fixture():
    with fitz.open() as doc:
        for n in range(3):
            doc.new_page().insert_text((60,80),'Hello '+str(n))
        doc.set_toc([[1,'First chapter',1],[2,'Notes',2]])
        doc.set_metadata({'title':'A short report','author':'Folio'})
        doc[1].set_rotation(90)
        doc[0].add_text_annot((120,130),'Check the dates')
        raw=doc.tobytes()
    with pikepdf.open(io.BytesIO(raw)) as pdf:
        data=io.BytesIO()
        pdf.save(data,object_stream_mode=pikepdf.ObjectStreamMode.generate,linearize=True)
    return data.getvalue()


def damage(raw, i):
    locations=[m.end() for m in re.finditer(rb'/Type\s*/XRef\s*/Length\s*\d+\s*/Filter\s*',raw)]
    assert len(locations)==2
    start=locations[i]
    assert raw[start:start+12]==b'/FlateDecode'
    return raw[:start]+b'/BadxxDecode'+raw[start+12:]


def legacy_stream(payload=b'opaque-literal-payload', *, objects=False):
    with pikepdf.new() as doc:
        page=doc.add_blank_page(page_size=(200,240))
        stream=doc.make_stream(payload)
        stream.Filter=pikepdf.Name('/Unsupported')
        if objects:
            page.Contents=doc.make_stream(b'0 .5 .7 rg 10 30 115 65 re f\n')
            doc.Root.Hidden=stream
            stream.Type=pikepdf.Name.ObjStm
            stream.N=1
            stream.First=4
        else:
            page.Contents=stream
        out=io.BytesIO()
        doc.save(out,compress_streams=False)
        raw=out.getvalue()
    if objects:
        return re.sub(rb'/Hidden \d+ 0 R',lambda m:b' '*len(m[0]),raw)
    header=b'<< /Filter /Unsupported /Length %d >>'%len(payload)
    malformed=b'<< /Length 99 /Filter /Unsupported >'
    assert header in raw and len(malformed)<=len(header)
    return raw.replace(header,malformed.ljust(len(header)),1)


class Recovery(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.source=Path(tmp.name)/'source.pdf'
        self.output=Path(tmp.name)/'copy.pdf'
        self.options=dict(input=self.source,output=self.output,command='qpdf-repair')
        self.raw=fixture()

    def test_either_damaged_index_preserves_text_bookmarks_notes_rotation_metadata(self):
        for i in range(2):
            with self.subTest(index=i):
                damaged=damage(self.raw,i)
                self.source.write_bytes(damaged)
                result=process(dict(self.options))
                self.assertTrue(result['verified'] and result['repaired'] and result['rebuiltXref'])
                self.assertEqual(self.source.read_bytes(),damaged)
                with pikepdf.open(self.output,attempt_recovery=False) as check:
                    self.assertEqual(check.check_pdf_syntax(),[])
                with fitz.open(self.output) as doc:
                    self.assertEqual(doc.metadata['author'],'Folio')
                    self.assertEqual(doc.metadata['title'],'A short report')
                    self.assertEqual(doc.get_toc(),[[1,'First chapter',1],[2,'Notes',2]])
                    self.assertEqual(doc[1].rotation,90)
                    first=doc[0]
                    self.assertEqual(next(first.annots()).info['content'],'Check the dates')
                    self.assertEqual([page.get_text().strip() for page in doc],['Hello 0','Hello 1','Hello 2'])
                with pdfium.PdfDocument(self.raw) as old,pdfium.PdfDocument(self.output) as new:
                    for k in range(3):
                        def digest(doc):
                            page=doc[k]
                            try:
                                image=page.render(scale=1.25)
                                return hashlib.sha256(bytes(image.buffer)).hexdigest()
                            finally:page.close()
                        self.assertEqual(digest(old),digest(new))

    def test_paired_import_only_repairs_a_copy_on_request(self):
        from bookmark_binding import process as binding
        damaged = damage(self.raw,0)
        self.source.write_bytes(damaged)
        args = dict(input=str(self.source),command="bookmark-binding",checkIndex=True)
        self.assertEqual(binding(args), {"status":"invalid", "canRepair":True})
        checked = binding({**args,"repairXref":True})
        self.assertEqual(checked["status"],"ready")
        self.assertTrue(checked["repaired"])
        self.assertEqual(checked["pages"],3)
        result = binding({**args,"repairXref":True,"output":str(self.output),
                          "imported":[[0,"End",3,"Fit",[],5,"#123456"]],"options":{"position":"append"}})
        self.assertEqual(result["imported"],1)
        with fitz.open(self.output) as doc:
            self.assertEqual(doc.get_toc()[-1],[1,"End",3])
            self.assertEqual(doc[1].rotation,90)
        self.assertEqual(self.source.read_bytes(),damaged)

    def test_no_fallback_on_normal_open_or_decrypt(self):
        self.source.write_bytes(damage(self.raw,0))
        for name in ['qpdf-status','qpdf-decrypt']:
            with self.assertRaises(ValueError):process(dict(self.options,command=name))
            self.assertFalse(self.output.exists())

    def test_signature_encryption_and_original_path_are_protected(self):
        for marker in (b'/ByteRange',b'/ByteR#61nge',b'/Encrypt',b'/Sig',b'/Perms'):
            data=damage(self.raw,0)+b'\n% '+marker+b'\n'
            self.source.write_bytes(data)
            with self.assertRaises(ValueError):_rebuild_xref(self.options)
            self.assertFalse(self.output.exists())
            with self.assertRaises(ValueError):process(dict(self.options,output=self.source))
            self.assertEqual(self.source.read_bytes(),data)

    def test_unknown_content_filter_cannot_disappear_during_recovery(self):
        with pikepdf.open(io.BytesIO(self.raw)) as doc:
            doc.pages[0].Contents=doc.make_stream(b'Untouched payload')
            doc.pages[0].Contents.Filter=pikepdf.Name('/UnknownFilter')
            doc.save(self.source,object_stream_mode=pikepdf.ObjectStreamMode.generate)
        with self.assertRaises(ValueError):
            _rebuild_xref(self.options)
        self.assertFalse(self.output.exists())

    def test_misplaced_final_pointer_only_affects_the_edit_buffer(self):
        with fitz.open() as doc:
            doc.new_page().insert_text((40,50),'Keep this line')
            doc.set_toc([[1,'First',1]])
            good=doc.tobytes()
        self.assertIsNone(indexed_edit_source(good))
        damaged=re.sub(rb'startxref\s+[0-9]+\s+%%EOF',b'startxref\n1\n%%EOF',good)
        original=hashlib.sha256(damaged).digest()
        repaired=indexed_edit_source(damaged)
        self.assertEqual(hashlib.sha256(damaged).digest(),original)
        with fitz.open(stream=repaired,filetype='pdf') as check:
            self.assertFalse(check.is_repaired)
            self.assertEqual(check.get_toc(),[[1,'First',1]])
            self.assertIn('Keep this line',check[0].get_text())
        with pikepdf.open(io.BytesIO(good)) as doc:
            doc.Root.Perms=pikepdf.Dictionary()
            protected=io.BytesIO()
            doc.save(protected)
        guarded=re.sub(rb'startxref\s+[0-9]+\s+%%EOF',b'startxref\n1\n%%EOF',protected.getvalue())
        with self.assertRaises(ValueError):indexed_edit_source(guarded)

    def test_review_is_opt_in_preserves_opaque_payload_and_reports_lost_objects(self):
        for objects in (False,True):
            raw=legacy_stream(objects=objects)
            self.source.write_bytes(raw)
            with self.assertRaises(ValueError):
                process(dict(self.options))
            info=process(dict(self.options,allowReview=True))
            self.assertTrue(info['repaired'] and info['verified'])
            self.assertEqual(info['reviewKind'],'objects' if objects else 'content')
            self.assertEqual(self.source.read_bytes(),raw)
            with pikepdf.open(self.output,attempt_recovery=False) as copy:
                if not objects:
                    page=copy.pages[0]
                    self.assertEqual(page.Contents.read_raw_bytes(),b'opaque-literal-payload')
                    self.assertEqual(page.Contents.Filter,'/Unsupported')
                    self.assertEqual(len(self.output.read_bytes()),len(raw))
                else:
                    self.assertEqual(copy.check_pdf_syntax(),[])
            self.output.unlink()

    def test_no_ambiguous_boundary_or_signature_or_changed_ink_in_review_mode(self):
        from unittest.mock import patch
        for payload in (b'first-endstream-second',b'123/Byte#52ange 456789'):
            self.source.write_bytes(legacy_stream(payload))
            with self.assertRaises(ValueError):
                process(dict(self.options,allowReview=True))
            self.assertFalse(self.output.exists())
        self.source.write_bytes(legacy_stream(objects=True))
        with patch('review_recovery._inventory',side_effect=[('page',b'a'),('page',b'b')]):
            with self.assertRaises(ValueError):
                process(dict(self.options,allowReview=True))
        self.assertFalse(self.output.exists())

    def test_jpeg2000_review_checks_pixels_without_using_pdfium_image_decoder(self):
        from unittest.mock import patch
        from review_recovery import _inventory
        with patch('ocr_raster.uses_jpx',return_value=True), \
             patch.object(pdfium.PdfPage,'render',side_effect=AssertionError("unexpected render")):
            first=_inventory(self.raw)
            self.assertEqual(first,_inventory(self.raw))
            with fitz.open(stream=self.raw,filetype='pdf') as doc:
                doc[0].draw_rect((90,140,140,190),fill=(1,0,0))
                self.assertNotEqual(first[-1],_inventory(doc.tobytes())[-1])


if __name__=='__main__':
    if len(sys.argv)==3 and sys.argv[1]=='--partial':
        Path(sys.argv[2]).write_bytes(legacy_stream())
    elif len(sys.argv)==3 and sys.argv[1]=='--fixture':
        Path(sys.argv[2]).write_bytes(damage(fixture(),0))
    else:
        unittest.main()
