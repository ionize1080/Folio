"""Regression for a producer role mapped to P around a separately raised footnote."""
from pathlib import Path
from types import SimpleNamespace
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "native"))
from structure_scope import annotate_paragraphs, block_owner


class TaggedParagraph(unittest.TestCase):
    def test_language_boundaries_keep_the_same_paragraph_alignment(self):
        from pypdf import PdfWriter
        from pypdf.generic import NameObject, DecodedStreamObject, ArrayObject, NumberObject
        from content import map_objects

        pdf = PdfWriter()
        page = pdf.add_blank_page(width=200, height=200)
        data = DecodedStreamObject()
        data.set_data(b'/Span << /MCID 0 /Lang (en-US) >> BDC BT (1) Tj ET EMC '
                      b'/Span << /MCID 1 /Lang (EN-us) >> BDC BT (a) Tj ET EMC '
                      b'/Span << /MCID 2 >> BDC BT (.) Tj ET EMC '
                      b'/Span << /MCID 3 /Lang (fr) >> BDC BT (texte) Tj ET EMC')
        page[NameObject('/Contents')] = pdf._add_object(data)
        page[NameObject('/FolioInspectionParagraphs')] = ArrayObject(
            ArrayObject([NumberObject(i), NumberObject(0)]) for i in range(4))
        _, entries = map_objects(page)
        descriptions = [dict(type='text', text=t, flowEditable=True) for t in ('1', 'a', '.', 'texte')]
        annotate_paragraphs(page, entries, descriptions)
        self.assertEqual([d['structureParagraph'] for d in descriptions], [0, 0, 1, 2])
        self.assertEqual({d['structureOwner'] for d in descriptions}, {0})

    def test_role_aliases_and_inline_boundaries(self):
        roles = {"/Introduction": "/TemplateBody", "/TemplateBody": "/P"}
        paragraph = {"/S": "/Introduction"}
        plain = {"/S": "/Span", "/P": paragraph}
        footnote = {"/S": "/Span", "/P": paragraph, "/A": {"/BaselineShift": 3.8}}
        self.assertIs(block_owner(plain, roles), paragraph)
        self.assertIsNone(block_owner(footnote, roles))
        self.assertIsNone(block_owner({"/S": "/Link"}, {"/Link": "/P"}))
        self.assertIsNone(block_owner(paragraph, {"/Introduction": "/Introduction"}))

        class Page(dict):
            pass
        page = Page({"/StructParents": 0})
        page.pdf = SimpleNamespace(root_object={
            "/StructTreeRoot": {"/RoleMap": roles,
                                "/ParentTree": {"/Nums": [0, [paragraph, plain, footnote, paragraph]]}}})
        entries = [{"structureScopes": [{"mcid": i}]} for i in range(4)]
        descriptions = [{"type": "text", "text": t, "flowEditable": True}
                        for t in ("Start", " continued", "1", " end")]
        annotate_paragraphs(page, entries, descriptions)
        a, b, note, c = descriptions
        self.assertEqual(a["structureParagraph"], b["structureParagraph"])
        self.assertNotIn("structureParagraph", note)
        self.assertNotEqual(a["structureParagraph"], c["structureParagraph"])
        self.assertEqual(a["structureOwner"], c["structureOwner"])


if __name__ == "__main__":
    unittest.main()
