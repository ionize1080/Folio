"""Check the standalone master index and its destinations after a real save."""
import base64
import hashlib
import io
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"native"))
import fitz
import pikepdf as p
from contents_bundle import process, outlines

N,D,A=p.Name,p.Dictionary,p.Array


class Master(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.directory=Path(tmp.name)
        self.parts=[]
        for i,name in enumerate(("城市 街道.pdf","Guide #2.pdf","Résumé.pdf")):
            filename=self.directory/name
            with p.new() as doc:
                page=doc.add_blank_page(page_size=(400,600))
                if i!=2:
                    end=doc.add_blank_page(page_size=(300,500)).obj
                    doc.Root.PageLabels=D(Nums=[0,D(S=N.r,St=9, P=p.String("Sec-"))])
                    doc.Root.Names=D(Dests=D(Names=[p.String("Final"),D(D=[end,N.XYZ,1.75,None,2])]))
                    doc.Root.Dests=D(Here=[end,N.FitR,40,50,120,200])
                    doc.Root.Outlines=doc.make_indirect(D(Type=N.Outlines))
                    root=doc.Root.Outlines
                    first=doc.make_indirect(D(Title=p.String("STREETS"),Dest=p.String("Final"),F=3,C=[1,0,0]))
                    root.First=first
                    item=doc.make_indirect(D(Title=p.String("里程"),A=D(S=N.GoTo,D=N.Here,Next=D(S=N.Launch))))
                    first.First=item
                    item.First=doc.make_indirect(D(Title=p.String("公交"),Dest=[page.obj,N.FitH,None]))
                    first.Next=doc.make_indirect(D(Title=p.String("Website"),A=D(S=N.URI,URI=p.String("https://example.com/"))))
                    first.Next.Next=doc.make_indirect(D(Title=p.String("Group")))
                    first.Next.Next.First=doc.make_indirect(D(Title=p.String("Details"),Dest=[page.obj,N.Fit]))
                doc.save(filename)
            self.parts.append(dict(path=str(filename),title=f"Document {i}",file="../volumes/"+name))
        self.original=self.hashes()

    def hashes(self):
        return [hashlib.sha256(Path(f["path"]).read_bytes()).hexdigest() for f in self.parts]

    def build(self,**opts):
        return process(dict(options=opts,files=self.parts))

    def test_links_and_outline(self):
        result=self.build(title="总目录",newWindow=True,paper="source",useBookmarkStyles=True)
        self.assertEqual(result["items"],11)
        self.assertEqual(result["skipped"],4)
        self.assertEqual(result["firstOnly"],1)
        self.assertEqual(self.hashes(),self.original)
        data=base64.b64decode(result["bytes"])
        self.assertNotIn(str(self.directory).encode(),data)
        with p.open(io.BytesIO(data)) as pdf:
            self.assertEqual(str(pdf.docinfo.Title),"总目录")
            self.assertEqual(pdf.Root.PageMode,N.UseOutlines)
            self.assertEqual(pdf.Root.Outlines.Count,11)
            marks=list(outlines(pdf,[100]))
            self.assertEqual([level for node,level in marks],[1,2,3,4,2,1,2,3,4,2,1])
            self.assertEqual(marks[0][0].Count,4)
            self.assertEqual(marks[1][0].Count,2)
            self.assertEqual(marks[1][0].F,3)
            self.assertEqual(list(marks[1][0].C),[1,0,0])
            self.assertEqual(marks[1][0].Parent.objgen,marks[0][0].objgen)
            self.assertEqual(marks[0][0].Next.Prev.objgen,marks[0][0].objgen)
            links=[a for pg in pdf.pages for a in pg.Annots]
            self.assertEqual([node.A.objgen for node,_ in marks],[a.A.objgen for a in links])
            for i,link in enumerate(links):
                action=link.A
                self.assertEqual(action.S,N.GoToR)
                self.assertTrue(action.NewWindow)
                self.assertNotIn("/Next",action)
                self.assertNotIn("/EF",action.F)
                self.assertEqual(str(action.F.UF),self.parts[i//5]["file"])
                self.assertTrue(bytes(action.F.UF).startswith(b"\xfe\xff"))
                self.assertEqual(str(action.F.F),str(action.F.UF))
            self.assertEqual(list(links[1].A.D),[1,N.XYZ,1.75,None,2])
            self.assertEqual(list(links[2].A.D),[1,N.FitR,40,50,120,200])
            self.assertEqual(list(links[3].A.D),[0,N.FitH,None])
            self.assertEqual(list(links[-1].A.D),[0,N.Fit])
            self.assertEqual(str(pdf.Root.PageLabels.Nums[1].P),"TOC-")
        with fitz.open(stream=data,filetype="pdf") as rendered:
            self.assertIn("Sec-x",rendered[0].get_text())

    def test_filtered_and_untargeted(self):
        result=self.build(invalid="heading",fileHeadings=False,depth=1,labelMode="named")
        self.assertEqual((result["items"],result["untargeted"]),(7,4))
        data=base64.b64decode(result["bytes"])
        with p.open(io.BytesIO(data)) as pdf:
            self.assertEqual(len(pdf.pages[0].Annots),3)
            self.assertNotIn("/A",pdf.Root.Outlines.First.Next)
            self.assertNotIn("/NewWindow",pdf.Root.Outlines.First.A)
        with fitz.open(stream=data,filetype="pdf") as rendered:
            self.assertIn("Final",rendered[0].get_text())

    def test_preview_and_staged_copy(self):
        options=dict(minLevel=2,depth=2,fileHeadings=False,includeBookmark=False,preview=True)
        preview=self.build(**options)
        self.assertIn("preview",preview)
        self.assertEqual(preview["items"],5)
        self.assertNotIn("bytes",preview)
        output=self.directory/"index.pdf"
        options["preview"]=False
        result=process(dict(files=self.parts,options=options,output=output))
        self.assertEqual(result["size"],output.stat().st_size)
        with p.open(output) as doc:
            self.assertNotIn("/Outlines",doc.Root)
            self.assertEqual(len(doc.pages[0].Annots),5)
        self.assertEqual(self.hashes(),self.original)

    def test_invalid_sources(self):
        with self.assertRaises(ValueError):
            self.build(minLevel=3,depth=2)
        with self.assertRaises(ValueError):
            process(dict(files=[],options={}))
        with p.new() as doc:
            doc.add_blank_page()
            doc.save(self.parts[2]["path"],encryption=p.Encryption(owner="a",user="b"))
        with self.assertRaisesRegex(ValueError,"第 3 份 PDF"):
            self.build()

    def test_byte_distinct_names_and_unicode_language_switch(self):
        self.parts=self.parts[:1]
        path=self.parts[0]["path"]
        name=p.String(b"\xfe\xff\0A")
        with p.open(path,allow_overwriting_input=True) as doc:
            doc.Root.Names=D(Dests=D(Kids=[D(Names=[p.String("A"),[doc.pages[1].obj,N.Fit],
                                                   name,[doc.pages[0].obj,N.Fit]])]))
            first=doc.Root.Outlines.First
            first.Title=p.String(b"\xef\xbb\xbf\x1benUS\x1bIntroduction")
            first.Dest=p.String("A")
            first.First.A=D(S=N.GoTo,D=name)
            doc.save(path)
        with p.open(io.BytesIO(base64.b64decode(self.build()["bytes"]))) as pdf:
            parent=pdf.Root.Outlines.First.First
            self.assertEqual(str(parent.Title),"Introduction")
            self.assertEqual(parent.A.D[0],1)
            self.assertEqual(parent.First.A.D[0],0)


if __name__=="__main__":
    unittest.main()
