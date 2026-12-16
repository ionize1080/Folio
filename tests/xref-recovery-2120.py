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


if __name__=='__main__':
    if len(sys.argv)==3 and sys.argv[1]=='--fixture':
        Path(sys.argv[2]).write_bytes(damage(fixture(),0))
    else:
        unittest.main()
