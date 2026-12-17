"""Verify inserted contents within the full PDF, independently of the preview."""
import base64
import io
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"native"))
import fitz
import pikepdf as p
from document_utilities import process

A,D,N=p.Array,p.Dictionary,p.Name


def entry(title,page=1,level=1,**fields):
    return dict(title=title,page=page,mode="XYZ",args=[12.125,101,None],level=level,**fields)


def rendered(data,page):
    with fitz.open(stream=data,filetype="pdf") as pdf:
        return pdf[page].get_pixmap(matrix=fitz.Matrix(.8,.8),alpha=False).samples


class Contents(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path=Path(temp.name)/"index.pdf"
        with fitz.open() as doc:
            for n in range(12):
                page=doc.new_page(width=390,height=570)
                page.insert_text((25,45),f"Original page {n+1}")
            data=doc.tobytes()
        with p.open(io.BytesIO(data)) as pdf:
            first=pdf.pages[0].obj
            first.CropBox=A([12,16,372,556])
            first.Rotate=90
            first.UserUnit=1.25
            pdf.Root.PageLabels=D(Nums=[0,D(S=N.r),2,D(S=N.D,P="Sec-",St=4)])
            pdf.save(self.path,min_version="1.6")
        self.before=self.path.read_bytes()

    def tearDown(self):
        self.assertEqual(self.path.read_bytes(),self.before)

    def run_toc(self,entries,**values):
        return process(dict(input=str(self.path),action="bookmark-tools",
                          options=dict(operation="contents",entries=entries,**values)))

    def test_hierarchy_style_and_visible_size(self):
        rows=[entry("Annual Report",2,named="Intro A"),
              dict(title="Appendices",headingOnly=True,level=1),
              entry("参考文献  折行与对齐",6,2),entry("Revision control",9,3)]
        rows += [entry("Section %03d   "%i+"叠加文字与索引书签"*6, i%12+1,2+i%3) for i in range(60)]
        options=dict(title="Contents",paper="source",insertAt=13,repeatTitle=False,footer=False,
                     titleAlign="center",labelMode="named",numberStyle="r",numberStart=4,
                     labelPrefix="Index-",leaderStyle="dashes",leading=1.65,compactSpaces=False,
                     marginLeft=36,marginRight=42,marginTop=31,marginBottom=42,indent=19,
                     styles=dict(title=dict(font="serif",bold=True,size=27,color="#123457"),
                                 level1=dict(font="sans",bold=True,size=15,color="#83532a"),
                                 level2=dict(font="noto",size=11,color="#173756"),
                                 level3=dict(font="mono",italic=True,size=10,color="#367153"),
                                 numbers=dict(font="mono",size=10,color="#734257")))
        preview=self.run_toc(rows,preview=True,previewPage=999,**options)
        self.assertEqual(preview["page"],preview["count"])
        self.assertGreater(preview["count"],2)
        self.assertEqual((preview["width"],preview["height"]),(675,450))
        self.assertEqual(preview["untargeted"],1)
        self.assertEqual(preview["missing"],0)
        self.assertEqual((fitz.Pixmap(base64.b64decode(preview["preview"])).width),1350)
        exported=self.run_toc(rows,**options)
        self.assertEqual(exported["count"],preview["count"])
        raw=base64.b64decode(exported["bytes"])
        with fitz.open(stream=raw,filetype="pdf") as doc:
            self.assertEqual(doc[12].get_label(),"Index-iv")
            self.assertEqual(doc[13].get_label(),"Index-v")
            self.assertEqual(doc[0].get_label(),"i")
            self.assertEqual(doc[5].get_label(),"Sec-7")
            self.assertEqual(doc[12].rect,fitz.Rect(0,0,675,450))
            first=doc[12].get_text()
            for s in ("Intro A","Sec-7","参考文献","Appendices"):
                self.assertIn(s,first)
            ordered=["Annual Report","Intro A","Appendices","参考文献","Sec-7","Revision control"]
            offsets=[first.index(token) for token in ordered]
            self.assertEqual(offsets,sorted(offsets))
            self.assertNotIn("Contents",doc[13].get_text())
            spans=[s for b in doc[12].get_text("dict")["blocks"] for line in b.get("lines",[]) for s in line["spans"]]
            title=next(s for s in spans if s["text"]=="Contents")
            self.assertRegex(title["font"],r"(Times|NimbusRoman).*Bold")
            self.assertAlmostEqual(title["size"],27)
            self.assertLess(abs((title["bbox"][0]+title["bbox"][2])/2-334.5),1)
            self.assertTrue(any(("Mono" in s["font"] or "Courier" in s["font"]) and "Revision" in s["text"] for s in spans))
            self.assertTrue(all(0<=s["bbox"][0] and s["bbox"][2]<=675 for s in spans))
        with p.open(io.BytesIO(raw)) as pdf:
            links=[a for pg in list(pdf.pages)[12:] for a in pg.obj.Annots]
            self.assertGreater(len(links),len(rows))
            self.assertNotIn("Appendices",{str(a.Contents) for a in links})
            self.assertEqual(links[0].Dest[0].objgen,pdf.pages[1].objgen)
            self.assertEqual(links[0].Dest[1],N.XYZ)
            self.assertAlmostEqual(float(links[0].Dest[2]),12.125)
            self.assertEqual(pdf.Root.Outlines.First.Dest[0].objgen,pdf.pages[12].objgen)
            self.assertFalse(pdf.check_pdf_syntax())
        for page in (0,5,11):
            self.assertEqual(rendered(self.before,page),rendered(raw,page))

    def test_pagination_numbering_before_and_after_insertion(self):
        for mode,first,last in (("logical","i","Sec-13"),("physical","1","13"),("original","1","12"),("none",None,None)):
            with self.subTest(mode=mode):
                result=self.run_toc([entry("Start",1),entry("End",12)],insertAt=3,
                      paper="custom",width=285,height=430,orientation="landscape",
                      labelMode=mode,leaderStyle="line",title="TOC",footer=False,includeBookmark=False)
                raw=base64.b64decode(result["bytes"])
                with fitz.open(stream=raw,filetype="pdf") as doc:
                    self.assertEqual(doc[2].rect,fitz.Rect(0,0,430,285))
                    self.assertEqual(len(doc[2].get_links()),2)
                    words=[s[4] for s in doc[2].get_text("words")]
                    self.assertCountEqual(words,["TOC","Start","End"]+([first,last] if first else []))
                    self.assertEqual(doc.get_toc(),[])

    def test_mixed_scripts_search_alignment_and_symbol_fallback(self):
        rows=[entry("السلام عليكم 102"),entry("התוכן 104"),entry("الفصل 2 • PDF"),
              entry("Einstein (هذا) - 2026"),entry("سنة 2019"),
              entry("सामाजिक विषय सूची"),entry("किताब क्षेत्र ⮊ ॥"),entry("Index 😀")]
        result=self.run_toc(rows,labelMode="original",title="索引",size=15,logical=False)
        self.assertEqual(result["missing"],0)
        raw=base64.b64decode(result["bytes"])
        with fitz.open(stream=raw,filetype="pdf") as doc:
            page=doc[0]
            self.assertEqual(len(page.get_links()),len(rows))
            self.assertGreater(page.search_for("السلام")[0].x0,page.rect.width/2)
            self.assertLess(page.search_for("Einstein")[0].x0,page.rect.width/2)
            text=page.get_text()
            for needle in ("السلام عليكم 102","התוכן 104","هذا","सामाजिक विषय सूची","किताब क्षेत्र","⮊","॥","😀"):
                self.assertEqual(text.count(needle),1,(needle,text))
            self.assertNotIn("�",text)
            self.assertTrue(page.search_for("الفصل"))
            first=[w for w in page.get_text("words") if w[4]=="1"][0]
            self.assertLess(first[0],page.rect.width/2)

    def test_staged_copy_is_exclusive_and_verified(self):
        file=self.path.with_name("index-copy.pdf")
        request=dict(input=str(self.path),action="bookmark-tools",output=str(file),
                     options=dict(operation="contents",entries=[entry("Start")]))
        preview=process({**request,"options":dict(request["options"],preview=True)})
        self.assertFalse(file.exists())
        self.assertIn("preview",preview)
        exported=process(request)
        self.assertTrue(exported["pdfCopy"])
        self.assertNotIn("bytes",exported)
        self.assertEqual(exported["size"],file.stat().st_size)
        with p.open(file) as pdf:
            self.assertEqual(len(pdf.pages),exported["pages"])
            self.assertEqual(pdf.pages[0].Annots[0].Dest[0].objgen,pdf.pages[1].obj.objgen)
        before=file.read_bytes()
        with self.assertRaises(FileExistsError):
            process(request)
        self.assertEqual(file.read_bytes(),before)

    def test_margin_limits_and_deep_outline(self):
        rows=[entry("Level one"),entry("Deep node",8,9000,named="P"*500)]
        x=self.run_toc(rows,paper="a5",labelMode="named",preview=True)
        self.assertEqual(x["shortened"],1)
        for bad in [dict(paper="custom",width=0,height=200),dict(paper="a5",marginLeft=400),
                    dict(numberStart=True),dict(paper="unknown"),dict(numberStyle="X"),
                    dict(leading=float("nan")),dict(styles={"title":{"color":"red"}}),
                    dict(styles={"numbers":{"font":"../bad.ttf"}}),dict(styles={"level1":{"size":False}})]:
            with self.subTest(options=bad):
                with self.assertRaises(ValueError):
                    self.run_toc(rows,preview=True,**bad)

    def test_parent_stays_with_first_child(self):
        rows=[entry(f"Item {i}") for i in range(4)]+[entry("Next part"),entry("First child",2,2)]
        result=self.run_toc(rows,paper="custom",width=380,height=224,
          marginTop=18,marginLeft=22,marginBottom=23,footer=False,repeatTitle=False)
        with fitz.open(stream=base64.b64decode(result["bytes"]),filetype="pdf") as doc:
            self.assertNotIn("Next part",doc[0].get_text())
            self.assertIn("Next part",doc[1].get_text())
            self.assertIn("First child",doc[1].get_text())


if __name__=="__main__":
    unittest.main()
