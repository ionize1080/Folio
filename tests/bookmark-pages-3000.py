"""ISO 32000-2 page trees, destinations, annotations, form fields and structure."""
from pathlib import Path
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "native"))
import pikepdf as p
from pikepdf import Dictionary as D, Array as A, Name as N, String as S

from bookmark_output import process
from bookmark_pages import subset


def blank(pdf, i):
    sheet = pdf.add_blank_page(page_size=(300 + i, 500))
    sheet.Contents = pdf.make_stream(f"% page {i}".encode())
    return sheet.obj


def run(folder):
    source, dest = folder / "source.pdf", folder / "selected.pdf"
    doc = p.Pdf.new()
    a, b, c, d = [blank(doc, i) for i in range(1, 5)]
    add = doc.make_indirect

    def local(page):
        return A([page, N.XYZ, 18, 403, None])

    def annotation(page, subtype, **args):
        return add(D(Type=N.Annot, Subtype=subtype, P=page, Rect=A([5, 10, 30, 20]), **args))

    # Old widget pointers and destinations referencing one unique content
    # stream are recoverable without matching visible text or page sizes.
    stale = add(D(Type=N.Page, Contents=d.Contents, MediaBox=d.MediaBox))
    gone = add(D(Type=N.Page, Contents=b.Contents, MediaBox=b.MediaBox))
    group = add(D(FT=N.Tx, T=S("Room")))
    first = annotation(a, N.Widget, Parent=group)
    second = annotation(b, N.Widget, Parent=group)
    group.Kids = A([first, second])
    field = annotation(c, N.Widget, FT=N.Tx, T=S("Code"))
    doc.Root.AcroForm = D(Fields=A([group, field]), CO=A([group, field]))
    doc.Root.PageLabels = D(Nums=A([0, D(S=N.r), 2, D(S=N.D, St=42, P=S("F-"))]))
    doc.Root.OpenAction = local(b)
    doc.Root.Names = D(Dests=add(D(Kids=A([
        add(D(Names=A([S("drop"), D(D=local(c))]), Limits=A([S("drop"), S("drop")]))),
        add(D(Names=A([S("keep"), local(d)]), Limits=A([S("keep"), S("keep")]))),
    ]))))
    doc.Root.Dests = D(Before=local(c), After=local(d))
    common = D(S=N.GoTo, D=S("keep"), Next=A([D(S=N.GoTo, D=N.Before), D(S=N.Named, N=N.NextPage)]))
    remote = D(S=N.GoToR, F=S("other.pdf"), D=A([2, N.Fit]))
    a.Annots = A([
        first,
        annotation(a, N.Link, A=common),
        annotation(a, N.Link, A=remote),
        annotation(a, N.Link, Dest=local(b)),
        annotation(a, N.Link, Dest=S("drop")),
        annotation(a, N.Link, Dest=N.Before),
        annotation(a, N.Link, Dest=local(gone)),
        annotation(a, N.Link, Dest=local(stale)),
        annotation(a, N.Highlight),
    ])
    b.Annots = A([second, annotation(b, N.Text, Contents=S("Only on b"))])
    c.Annots = A([field, annotation(c, N.Underline)])
    note = annotation(stale, N.Text, Contents=S("On fourth"))
    d.Annots = A([note])
    root = add(D(Type=N.StructTreeRoot))
    element = add(D(Type=N.StructElem, S=N.Document, P=root, Pg=b))
    deleted = add(D(Type=N.StructElem, S=N.P, P=element, Pg=b, K=0))
    kept = add(D(Type=N.StructElem, S=N.P, P=element, Pg=d, K=0))
    element.K = A([deleted, kept])
    root.K = element
    b.StructParents, d.StructParents = 2, 3
    root.ParentTree = add(D(Nums=A([2, A([deleted]), 3, A([kept])])))
    root.IDTree = add(D(Names=A([S("deleted"), deleted, S("kept"), kept])))
    doc.Root.StructTreeRoot = root
    doc.save(source)
    before = source.read_bytes()
    scan = process(dict(input=source, options=dict(operation="page-inventory")))
    assert scan == dict(comments=[2, 4], highlights=[1], marks=[1, 3], signed=False), scan
    result = process(dict(input=source, output=dest, options=dict(operation="subset", order=[1, 4])))
    assert result["pages"] == 2 and result["removedLinks"] == 4, result
    assert source.read_bytes() == before
    with p.open(dest, attempt_recovery=False) as pdf:
        assert len(pdf.pages) == 2
        assert len([v for v in pdf.objects if isinstance(v, D) and v.get("/Type") == N.Page]) == 2
        x, y = pdf.pages
        assert x.label == "i" and y.label == "F-43"
        assert x.Contents.read_bytes() == b"% page 1" and y.Contents.read_bytes() == b"% page 4"
        assert all("% page 2" not in str(v.read_bytes()) for v in pdf.objects if isinstance(v, p.Stream))
        assert "/OpenAction" not in pdf.Root
        assert "/Before" not in pdf.Root.Dests and pdf.Root.Dests.After[0].objgen == y.objgen
        assert len(pdf.Root.Names.Dests.Kids) == 1
        assert pdf.Root.Names.Dests.Kids[0].Names[1][0].objgen == y.objgen
        assert len(x.Annots) == 5 and x.Annots[1].A.D == S("keep")
        assert len(x.Annots[1].A.Next) == 1 and x.Annots[1].A.Next[0].N == N.NextPage
        assert x.Annots[2].A.S == N.GoToR and x.Annots[2].A.D[0] == 2
        assert x.Annots[3].Dest[0].objgen == y.objgen
        assert y.Annots[0].P.objgen == y.objgen
        form = pdf.Root.AcroForm
        assert len(form.Fields) == len(form.CO) == 1 and len(form.Fields[0].Kids) == 1
        assert form.Fields[0].Kids[0].objgen == x.Annots[0].objgen
        tree = pdf.Root.StructTreeRoot
        assert "/Pg" not in tree.K and len(tree.K.K) == 1 and tree.K.K[0].Pg.objgen == y.objgen
        assert len(tree.ParentTree.Nums) == 2 and tree.ParentTree.Nums[0] == 3
        assert str(tree.IDTree.Names[0]) == "kept" and len(tree.IDTree.Names) == 2
    with p.open(source) as pdf:
        for order in ([], [0], [5], [1, 1], [3, 2], [True], [1.1], [None], "2"):
            try:
                subset(pdf, order)
            except ValueError:
                continue
            raise AssertionError(order)


def widgets(folder):
    path = folder / "widgets.pdf"
    pdf = p.Pdf.new()
    one, two = [blank(pdf, n) for n in (1, 2)]
    parent = pdf.make_indirect(D(FT=N.Tx, T=S("Street")))
    field = pdf.make_indirect(D(Type=N.Annot, Subtype=N.Widget, P=one, Parent=parent))
    orphan = pdf.make_indirect(D(Type=N.Page, Contents=pdf.make_stream(b"% removed"), Resources=D()))
    hidden = pdf.make_indirect(D(Type=N.Annot, Subtype=N.Widget, P=orphan, Parent=parent))
    parent.Kids = A([field, hidden])
    one.Annots = A([field])
    subset(pdf, [1], output=path)
    with p.open(path) as result:
        assert len(result.Root.AcroForm.Fields) == 1
        assert len(result.Root.AcroForm.Fields[0].Kids) == 1
        assert "/Helv" in result.Root.AcroForm.DR.Font
        assert sum(isinstance(v, D) and v.get("/Type") == N.Page for v in result.objects) == 1


if __name__ == "__main__":
    with tempfile.TemporaryDirectory() as tmp:
        run(Path(tmp))
        widgets(Path(tmp))
    print("PASS subset, retained labels, structure, action chains, old page aliases and form fields")
