"""Check portable GoToR navigation, refresh ownership and protected sources."""
import io
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"native"))
import fitz
import pikepdf as p
import worker

N, D, A = p.Name, p.Dictionary, p.Array
XMP = b'<x:xmpmeta xmlns:x="adobe:ns:meta/"><unregistered:item>alpha</unregistered:item></x:xmpmeta>'


class Navigation(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.files = [dict(file=name, title=name[:-4]) for name in
                      ("城市 #1.pdf", "Guide 2.pdf", "Re\u0301sume\u0301 🌈.pdf")]
        self.options = dict(title="Related documents", update=True, show=True, newWindow=True)

    def fixture(self, mode="normal"):
        path = self.root/(mode+".pdf")
        with fitz.open() as doc:
            for i in range(2):
                doc.new_page(width=402, height=598).insert_text((22,50),"Original %d" % i)
            doc.set_toc([[1,"A",1],[2,"Section",2],[1,"B",2]],collapse=1)
            src = doc.tobytes()
        with p.open(io.BytesIO(src)) as doc:
            doc.Root.Metadata = doc.make_stream(XMP, Type=N.Metadata, Subtype=N.XML)
            root = doc.Root.Outlines
            root.Count = 88  # A stale count is not evidence of 88 visible items.
            one, two = root.First, root.Last
            one.Count = -1
            two.A = D(S=N.URI,URI=p.String("https://example.org/"))
            if "/Dest" in two:
                del two.Dest
            if mode=="last-child":
                root.Last = one.First
            elif mode=="earlier":
                root.Last = one
            elif mode=="cycle":
                two.Next = one
            elif mode=="orphan":
                root.Last = doc.make_indirect(D(Title=p.String("Lost")))
            elif mode=="signature":
                doc.Root.Detached = doc.make_indirect(D(Type=N.Sig,ByteRange=A([0,1,4,8])))
            elif mode in ("inherited","unfilled"):
                field = doc.make_indirect(D(FT=N.Sig,T=p.String("Approval")))
                child = doc.make_indirect(D(Parent=field))
                if mode=="inherited":
                    child.V = D(ByteRange=A([0,2,4,6]))
                field.Kids = A([child])
                doc.Root.AcroForm = D(Fields=A([field]))
            elif mode=="empty":
                doc.Root.Outlines = doc.make_indirect(D(Type=N.Outlines,Count=0))
                doc.Root.Outlines.Last = doc.Root.Outlines
            elif mode=="no-outline":
                del doc.Root.Outlines
            opts = {"encryption":p.Encryption(owner="test-owner",user="local")} if mode=="password" else {}
            doc.save(path, fix_metadata_version=False, **opts)
        return path

    def inspect(self,path):
        return worker.run(dict(command="bookmark-binding",input=str(path)))

    def write(self,path,out="copy.pdf",**opts):
        output = self.root/out
        result = worker.run(dict(command="bookmark-binding", input=str(path), output=str(output),
                                 index=1, files=self.files, options={**self.options, **opts}))
        self.assertEqual(result["links"],len(self.files)-1)
        self.assertEqual(result["size"],output.stat().st_size)
        return output,result

    def test_import_preorder_visibility_views_unicode_and_original_actions(self):
        source = self.fixture()
        original = source.read_bytes()
        rows = [
            [0, "A title  ✨", None, None, [], 4, "#263449"],
            [1, "Closed", 2, "XYZ", [None, 32.123456789, 0], 3, "#012345"],
            [2, "Subtree", 1, "Fit", [], 4, "#99FF11"],
            [3, "深层", 2, "FitH", [None], 0, "#AABBCC"],
            [1, "Section", 1, "FitV", [0], 4, "#ff1100"],
            [0, "View", 2, "FitR", [-100, 45, 223, 610], 6, "#ff0000"],
            [1, "B", 1, "FitB", [], 5, "#123ABC"],
            [1, "BH", 1, "FitBH", [42], 0, "#001122"],
            [1, "BV", 2, "FitBV", [None], 4, "#332211"],
        ]
        for position in ["append", "prepend", "replace"]:
            out = self.root / (position + ".pdf")
            result = worker.run(dict(command="bookmark-binding", input=str(source), output=str(out),
                                     imported=rows, options=dict(position=position, show=True)))
            self.assertEqual(result["imported"], 9)
            self.assertEqual(self.inspect(out)["bookmarks"], 9 if position=="replace" else 12)
            self.assertEqual(original, source.read_bytes())
            with p.open(out, attempt_recovery=False) as doc:
                root = doc.Root.Outlines
                self.assertEqual(doc.Root.Metadata.read_bytes(), XMP)
                self.assertEqual(doc.Root.PageMode, N.UseOutlines)
                self.assertEqual(root.Count, 7 if position=="replace" else 9)
                first = root.First.Next.Next if position=="append" else root.First
                self.assertEqual(str(first.Title), rows[0][1])
                self.assertNotIn("/Dest", first)
                self.assertEqual(first.Count, 2)
                self.assertEqual(first.First.Count, -2)
                self.assertEqual(first.First.First.Count, 1)
                self.assertEqual(first.First.F, 3)
                self.assertAlmostEqual(float(first.First.Dest[3]), rows[1][4][1], places=8)
                self.assertEqual(first.First.Dest[4], 0)
                self.assertEqual(first.Next.Count, 3)
                if position != "replace":
                    old = root.First.Next if position=="append" else root.Last
                    self.assertEqual(old.A.S, N.URI)
                    self.assertEqual(str(old.A.URI), "https://example.org/")
            with fitz.open(source) as original_doc, fitz.open(out) as checked:
                self.assertEqual([pg.get_pixmap().samples for pg in original_doc],
                                 [pg.get_pixmap().samples for pg in checked])

    def test_import_rejects_actions_malformed_views_and_unsafe_sources(self):
        row = [0, "Heading", 1, "Fit", [], 4, "#123456"]
        source = self.fixture()
        out = self.root / "rejected.pdf"
        def write(path, items, position="append"):
            return worker.run(dict(command="bookmark-binding", input=str(path), output=str(out),
                                   imported=items, options=dict(position=position)))
        for i, value in [(0,1), (1,{}), (2,3), (2,True), (2,None), (3,"URI"), (3,"GoToR"),
                         (4,[42]), (5,8), (6,"#FF")]:
            bad = list(row)
            bad[i] = value
            with self.assertRaises(ValueError):
                write(source, [bad])
        for bad in [[], [{"path":"external"}], [[0,"Title",1,"FitR",[0,30,5,12],0,"#123456"]]]:
            with self.assertRaises(ValueError):
                write(source, bad)
        with self.assertRaises(ValueError):
            write(source, [row], position="other")
        for mode in ("signature","inherited","cycle","orphan"):
            with self.assertRaises(ValueError):
                write(self.fixture(mode), [row])
        self.assertFalse(out.exists())

    def test_destinations_metadata_and_counts(self):
        for mode in ("normal","last-child","earlier","empty","no-outline"):
            with self.subTest(mode=mode):
                source = self.fixture(mode)
                original = source.read_bytes()
                self.assertEqual(self.inspect(source)["status"],"ready")
                out, result = self.write(source,mode+"-result.pdf")
                self.assertFalse(result["updated"])
                self.assertEqual(source.read_bytes(),original)
                with fitz.open(source) as a, fitz.open(out) as b:
                    self.assertEqual([p.get_pixmap().samples for p in a],
                                     [p.get_pixmap().samples for p in b])
                with p.open(out) as pdf:
                    self.assertEqual(pdf.Root.Metadata.read_bytes(),XMP)
                    self.assertEqual(pdf.Root.PageMode,N.UseOutlines)
                    root = pdf.Root.Outlines
                    group = root.First
                    self.assertEqual(root.Count,4 if mode in ("empty","no-outline") else 6)
                    self.assertEqual(group.Parent.objgen,root.objgen)
                    self.assertNotIn("/Prev",group)
                    self.assertEqual(group.Count,3)
                    first = group.First
                    middle = first.Next
                    self.assertEqual(middle.Next.objgen,group.Last.objgen)
                    self.assertEqual(group.Last.Prev.objgen,middle.objgen)
                    self.assertNotIn("/Next",group.Last)
                    self.assertEqual(middle.Dest[0].objgen,pdf.pages[0].obj.objgen)
                    self.assertEqual(middle.Dest[1],N.Fit)
                    self.assertNotIn("/A",middle)
                    for j,node in [(0,first),(2,group.Last)]:
                        self.assertEqual(node.A.S,N.GoToR)
                        self.assertEqual(node.A.D,A([0,N.Fit]))
                        self.assertTrue(node.A.NewWindow)
                        self.assertEqual(str(node.A.F.UF),self.files[j]["file"])
                        self.assertTrue(bytes(node.A.F.UF).startswith(b"\xfe\xff"))
                        self.assertEqual(str(node.A.F.F),self.files[j]["file"])
                    if mode not in ("empty","no-outline"):
                        self.assertEqual(group.Next.Count,-1)
                        self.assertEqual(group.Next.Prev.objgen,group.objgen)
                        self.assertEqual(str(root.Last.A.URI),"https://example.org/")
                        self.assertEqual(str(group.Next.First.Title),"Section")

    def test_refresh_and_edit_ownership(self):
        out,_ = self.write(self.fixture())
        self.assertEqual(self.inspect(out)["previous"],0)
        dst,result = self.write(out,"refresh.pdf",title="New list",newWindow=False,last=True)
        self.assertTrue(result["updated"])
        with p.open(dst) as pdf:
            root = pdf.Root.Outlines
            self.assertEqual(root.Count,6)
            self.assertNotIn("/Prev",root.First)
            self.assertEqual(str(root.Last.Title),"New list")
            self.assertNotIn("/NewWindow",root.Last.First.A)
            self.assertEqual(root.Last.Prev.objgen,root.First.Next.objgen)
        for i in range(4):
            edited = self.root/("changed-%d.pdf" % i)
            with p.open(dst) as pdf:
                group = pdf.Root.Outlines.Last
                if i==0:
                    group.First.Title = p.String("Custom label")
                elif i==1:
                    group.First.A.D = A([1,N.Fit])
                elif i==2:
                    group.Last.C = A([0,0,1])
                else:
                    group.Last.A.Next = D(S=N.GoTo,D=A([pdf.pages[0].obj,N.Fit]))
                pdf.save(edited,fix_metadata_version=False)
            self.assertIsNone(self.inspect(edited)["previous"])
            newer,result = self.write(edited,"new-%d.pdf" % i)
            self.assertFalse(result["updated"])
            self.assertEqual(self.inspect(newer)["bookmarks"],11)

    def test_protected_copies_and_paths(self):
        self.assertEqual(self.inspect(self.fixture("unfilled"))["status"],"ready")
        for mode,status in [("signature","signed"),("inherited","signed"),("password","locked"),
                            ("cycle","outline"),("orphan","outline")]:
            src = self.fixture(mode)
            self.assertEqual(self.inspect(src)["status"],status)
            with self.assertRaises((ValueError,p.PasswordError)):
                self.write(src)
            self.assertFalse((self.root/"copy.pdf").exists())
        bad = self.root/"bad.pdf"
        bad.write_bytes(b"not a readable PDF")
        self.assertEqual(self.inspect(bad)["status"],"invalid")
        self.files[0]["file"] = "../outside.pdf"
        with self.assertRaises(ValueError):
            self.write(self.fixture())

    def test_large_navigation_group_and_existing_target(self):
        self.files = [dict(file=f"Volume {i}.pdf",title=str(i)) for i in range(100)]
        output,result = self.write(self.fixture())
        self.assertEqual(result["links"],99)
        self.assertEqual(self.inspect(output)["previous"],0)
        before = output.read_bytes()
        with self.assertRaises(FileExistsError):
            self.write(self.fixture())
        self.assertEqual(output.read_bytes(),before)


if __name__ == "__main__":
    unittest.main()
