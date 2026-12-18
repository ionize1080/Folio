"""ISO 32000-2 7.11, 12.6.4.3, 12.6.4.6, 12.6.4.8 and Annex O."""
from decimal import Decimal
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"native"))
import pikepdf as p
from pikepdf import Array as A, Dictionary as D, Name as N

from bookmark_actions import convert_files, fragment, web_root
from bookmark_output import process


def urls():
    assert web_root("https://EXAMPLE.org/a%20b/文") == "https://example.org/a%20b/%E6%96%87/"
    assert web_root("http://[::1]:8080") == "http://[::1]:8080/"
    for s in ["ftp://example.org", "/dir", "https://", "http://a:65536", "https://a/b?x",
              "http://a#b", "https://me:pw@a", "https://a/p%2fq", "http://a/b/%2e%2e",
              "http://a\\b", "https://a/\npath", "file:///C:/folder", "https://exa mple.org"]:
        try:
            web_root(s)
        except ValueError:
            continue
        raise AssertionError(s)
    def dest(d):
        return fragment(D(S=N.GoToR, D=d))
    assert dest(A([0,N.Fit])) == ("#page=1&view=Fit", False)
    assert dest(A([6,N.FitH,Decimal("100.20")])) == ("#page=7&view=FitH,100.2", False)
    assert dest(A([2,N.XYZ,None,None,Decimal("1.75")])) == ("#page=3&zoom=175", False)
    assert dest(A([1,N.XYZ,20,30,None])) == ("#page=2", True)
    assert dest(A([1,N.FitR,0,4,50,80])) == ("#page=2", True)
    assert dest(p.String(b"a/%?# +\x81")) == ("#nameddest=a%2F%25%3F%23%20%2B%81", False)
    assert dest(N("/A&B")) == ("#nameddest=A%26B", False)
    assert fragment(D(S=N.GoToR,SD=A([p.String(b"id-1"),N.Fit]))) == ("#structelem=id-1", True)


def files(root):
    original = root/"original.pdf"
    with p.new() as pdf:
        page = pdf.add_blank_page()
        spec = D(Type=N.Filespec,F="legacy.pdf",UF="a/../b/文 #?.pdf")
        shared = pdf.make_indirect(D(S=N.GoToR,F=spec,D=A([3,N.FitV,None]),NewWindow=True))
        pdf.Root.OpenAction = shared
        outline = pdf.make_indirect(D(Type=N.Outlines,Count=1))
        node = pdf.make_indirect(D(Title="Report",Parent=outline,A=shared))
        pdf.Root.Outlines = outline
        outline.First = outline.Last = node
        actions = [
            shared, D(S=N.Launch,F=r"C:\Files\reports\1.pdf"), D(S=N.Launch,F="/C/files/2.pdf"),
            D(S=N.Launch,F="//host/share/3.pdf"), D(S=N.Launch,F="../doc/4.txt"),
            D(S=N.Launch,F="5.pdf",Win=D(F="5.pdf")), D(S=N.GoToR,F="6.pdf",D=A([-1,N.Fit])),
            D(S=N.Launch,F=D(F="7.pdf",EF=D())), D(S=N.Launch,F=D(F="8.pdf",FS=N.URL)),
            D(S=N.Launch,F="9.pdf",Next=D(S=N.Named,N=N.Print)), D(S=N.URI,URI="https://example.org/keep"),
            D(S=N.Launch,F="10.pdf"), D(S=N.Launch,F="bad\nname.pdf"),
        ]
        annots = [pdf.make_indirect(D(Type=N.Annot,Subtype=N.Link,Rect=[1,2,50,30],A=a)) for a in actions]
        annots[11].Dest = A([page.obj,N.Fit])
        # Shared link objects count once. All owners of one action remain independent.
        page.Annots = A(annots + annots[:1])
        pdf.save(original)
    base = "https://example.org/docs/"
    opts = dict(operation="web-links", webRoot=base)
    before = original.read_bytes()
    with p.open(original) as pdf:
        def preview(**settings):
            return convert_files(pdf, dict(opts, preview=True, **settings))
        result = preview()
        assert (result["count"],result["links"],result["bookmarks"]) == (2,1,1)
        assert result["items"][0]["url"] == base+"b/%E6%96%87%20%23%3F.pdf#page=4&view=FitV"
        assert preview(fileRoot="C:/files/")["count"] == 2
        assert preview(fileRoot="/C/Files/")["count"] == 2
        assert preview(fileRoot=r"\\HOST\Share")["count"] == 1
        assert preview(fileRoot="../doc",pdfOnly=False)["items"][0]["url"] == base+"4.txt"
        assert preview(fileRoot="b")["count"] == 2
        assert preview(fileRoot="c:/file")["count"] == 0
        assert preview(flatten=True)["count"] == 5
        assert preview(scope="links",flatten=True,pdfOnly=False)["count"] == 5
        assert preview(scope="bookmarks",keepTarget=False)["items"][0]["url"] == base+"b/%E6%96%87%20%23%3F.pdf"
        assert pdf.Root.Outlines.First.A.S == N.GoToR and pdf.pages[0].Annots[0].A.S == N.GoToR
    for scope in ("bookmarks","links","both"):
        output = root/(scope+".pdf")
        res = process(dict(input=str(original), output=str(output), options=dict(opts,scope=scope)))
        assert res["count"] == (2 if scope=="both" else 1)
        with p.open(output,attempt_recovery=False) as doc:
            a = doc.pages[0].Annots
            assert doc.Root.OpenAction.S == N.GoToR
            assert doc.Root.Outlines.First.A.S == (N.GoToR if scope=="links" else N.URI)
            assert a[0].A.S == (N.GoToR if scope=="bookmarks" else N.URI)
            assert a[9].A.Next.N == N.Print
            assert str(a[10].A.URI) == "https://example.org/keep"
            assert a[11].A.S == N.Launch
    assert before == original.read_bytes()


def sources():
    from bookmark_actions import link_target
    with p.new() as pdf:
        def uri(text, repair=False):
            return link_target(pdf, D(S=N.URI,URI=p.String(text)),repair)
        assert uri(b"https://example.org/\x00")["uri"]=="https://example.org/"
        assert uri("https://example.org/文".encode())["uri"]=="https://example.org/文"
        assert uri("mailto:editor@example.org")["actionType"]=="URI"
        assert uri("ftp://example.org/p.pdf")["actionType"]=="URI"
        assert not uri("example.org/outline")
        assert uri("example.org/outline", True)["uri"]=="https://example.org/outline"
        assert uri("http:example.org", True)["repaired"]
        for text in ("test.pdf","docs/abc","data:text/plain,x","file:///C:/x","a@example.org",
                     "javascript:void(0)","https://usr:pwd@example.org","https://example.org/a\nb"):
            assert not uri(text, True)
        pdf.Root.URI=D(Base="https://example.org/base/")
        assert uri("images/a.html")["uri"]=="https://example.org/base/images/a.html"
        assert not link_target(pdf,D(S=N.URI,URI="/a",IsMap=True))
        assert not link_target(pdf,D(S=N.Launch,F="file.pdf"))
        def remote(d,**settings):
            return link_target(pdf,D(S=N.GoToR,F="maps/summary.pdf",D=d,**settings))
        assert remote(p.String(b"\x00\xff"))["remote"]["destination"]["bytes"]==[0,255]
        assert remote(N.Named)["remote"]["destination"]==dict(legacy="Named")
        assert remote(A([2,N.FitH,220]))["remote"]["destination"]==dict(page=3,mode="FitH",args=[220])
        assert not remote(A([0,N.Fit]),Next=D(S=N.URI,URI="/a"))
        assert not remote(A([0,N.Fit]),SD=A([p.String("ID"),N.Fit]))
        assert not remote(A([-1,N.Fit]))
        assert not remote(A([1,N.FitR,10,4,1,1]))
        assert not remote(A([1,N.XYZ,1,4,-2]))
        assert not link_target(pdf,D(S=N.GoToR,F="https://example.org/report.pdf",D=N.Named))


if __name__ == "__main__":
    urls()
    sources()
    with tempfile.TemporaryDirectory() as d:
        files(Path(d))
    print("PASS file actions, UTF-8, fragments, source roots, shared actions and copy-only saves")
