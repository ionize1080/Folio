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

    def test_update_changes_length_without_breaking_page_identities(self):
        src=self.path.with_name("body.pdf")
        with p.open(self.path) as pdf:
            first=pdf.pages[0].obj
            first.Annots=A([pdf.make_indirect(D(Type=N.Annot,Subtype=N.Link,Rect=[0,0,20,20],
                Dest=[pdf.pages[7].obj,N.XYZ,9,11,None]))])
            pdf.Root.Outlines=pdf.make_indirect(D(Type=N.Outlines,Count=1))
            mark=pdf.make_indirect(D(Title=p.String("Body"),Parent=pdf.Root.Outlines,
                                    Dest=[pdf.pages[5].obj,N.Fit]))
            pdf.Root.Outlines.First=pdf.Root.Outlines.Last=mark
            pdf.save(src)
        def generate(entries,**opts):
            r=process(dict(input=str(src),action="bookmark-tools",
                           options=dict(operation="contents",entries=entries,paper="a5",**opts)))
            src.write_bytes(base64.b64decode(r["bytes"]))
            return r
        rows=[entry(f"Section {j}",8,2) for j in range(43)]
        initial=generate(rows,insertAt=3,title="Contents")
        count=initial["count"]
        self.assertGreater(count,1)
        with p.open(src) as doc:
            doc.Root.Dests=D(Index=A([doc.pages[2].obj,N.Fit]))
            buf=io.BytesIO()
            doc.save(buf)
        src.write_bytes(buf.getvalue())
        g=process(dict(input=str(src),action="bookmark-tools",options=dict(operation="contents-list")))["groups"]
        self.assertEqual(len(g),1)
        self.assertEqual((g[0]["start"],g[0]["title"]),(3,"Contents"))
        for num in (74,2,37):
            r=generate([entry("Contents",3)]+[entry(f"Section {j}",8+count) for j in range(num)],
                       title="Revised "+str(num),updateGroup=g[0]["id"],labelMode="physical")
            self.assertEqual(r["replaced"],count)
            count=r["count"]
            self.assertEqual(r["items"],num)
            with p.open(src) as pdf:
                self.assertEqual(len(pdf.pages),12+count)
                self.assertEqual(pdf.Root.Dests.Index[0].objgen,pdf.pages[2].obj.objgen)
                self.assertEqual(pdf.Root.Outlines.First.Dest[0].objgen,pdf.pages[2].obj.objgen)
                self.assertEqual(str(pdf.Root.Outlines.First.Title),"Revised "+str(num))
                self.assertEqual(str(pdf.Root.Outlines.First.Next.Title),"Body")
                self.assertEqual(pdf.Root.Outlines.Count,2)
                self.assertEqual(pdf.Root.Outlines.First.Next.Dest[0].objgen,pdf.pages[5+count].obj.objgen)
                self.assertEqual(pdf.pages[0].Annots[0].Dest[0].objgen,pdf.pages[7+count].obj.objgen)
                self.assertEqual(pdf.pages[2].Annots[0].Dest[0].objgen,pdf.pages[7+count].obj.objgen)
            with fitz.open(src) as doc:
                self.assertEqual(doc[2+count].get_label(),"Sec-4")
                self.assertIn(str(8+count),doc[2].get_text())
                self.assertEqual(rendered(self.before,7),rendered(src.read_bytes(),7+count))

    def test_update_protects_new_comments_edited_pages_and_incoming_links(self):
        result=self.run_toc([entry(f"Entry {i}") for i in range(50)],paper="a5")
        data=base64.b64decode(result["bytes"])
        self.assertGreater(result["count"],1)
        dest=self.path.with_name("review.pdf")
        for mode in ("annotation","edited","reference","removed"):
            with p.open(io.BytesIO(data)) as pdf:
                if mode=="annotation":
                    pdf.pages[0].obj.Annots.append(pdf.make_indirect(D(Type=N.Annot,Subtype=N.Text,Rect=[1,1,25,25])))
                elif mode=="edited":
                    pdf.pages[0].obj.Contents=pdf.make_stream(b"q 1 0 0 rg 0 0 20 20 re f Q")
                elif mode=="reference":
                    pdf.Root.OpenAction=A([pdf.pages[1].obj,N.Fit])
                else:
                    del pdf.pages[1]
                pdf.save(dest)
            before=dest.read_bytes()
            with self.subTest(mode=mode), self.assertRaisesRegex(ValueError,"目录"):
                process(dict(input=str(dest),action="bookmark-tools",
                           options=dict(operation="contents",entries=[entry("Intro",9)],updateGroup="auto")))
            self.assertEqual(before,dest.read_bytes())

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

    def test_searchable_list_does_not_copy_actions_or_map_control_bytes_to_other_letters(self):
        from bookmark_output import print_bookmark_list
        rows = [
            dict(level=1,title="Part One",label="",action={"S":"URI","URI":"https://example.org/"}),
            dict(level=2,title="Date \x032025年6月30日\x04",label="iv",color="#265994"),
            dict(level=3,title="Deep section",label="A-13",italic=True),
        ]
        rows.extend(dict(level=1,title="Item %d"%i,label=str(i+1)) for i in range(95))
        result = print_bookmark_list(dict(entries=rows,style=True,title="清单",paper="a5"))
        self.assertGreater(result["count"],3)
        self.assertEqual(result["untargeted"],1)
        self.assertEqual(result["missing"],0)
        raw=base64.b64decode(result["bytes"])
        with fitz.open(stream=raw,filetype="pdf") as doc:
            page=doc[0]
            text=page.get_text()
            self.assertIn("2025年6月30日",text)
            self.assertIn("A-13",text)
            self.assertNotIn("\u05cd",text)
            self.assertNotIn("\u05ce",text)
            self.assertLess(page.search_for("Part One")[0].x0,page.search_for("Date")[0].x0)
            self.assertLess(page.search_for("Date")[0].x0,page.search_for("Deep section")[0].x0)
            self.assertIn("Item 94",doc[-1].get_text())
        with p.open(io.BytesIO(raw),attempt_recovery=False) as doc:
            self.assertNotIn("/OpenAction",doc.Root)
            self.assertNotIn("/Outlines",doc.Root)
            self.assertTrue(all("/Annots" not in pg.obj for pg in doc.pages))
        for opts in [dict(paper="source"),dict(size=-1),dict(entries=[]),dict(entries=[{"level":-1}])]:
            with self.assertRaises(ValueError):
                print_bookmark_list({"entries":rows, **opts})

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
