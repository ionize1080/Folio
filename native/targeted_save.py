"""Keep the original PDF graph when only a single tagged page is changing.

The paragraph writer still validates every MCID against the full PdfReader.
Only its content stream and its own new Form resources are imported back.
"""
import io
import pikepdf

def candidate(reader, edits):
    if not edits or reader.is_encrypted or '/StructTreeRoot' not in reader.root_object:
        return None
    number=edits[0].get('page')
    if type(number) is not int or not 1<=number<=len(reader.pages) or len(reader.pages)<32:
        return None
    if any(e.get('page')!=number or e.get('type')!='flow' for e in edits):
        return None
    return number


def join(original, replacement, owner, number, count):
    """Decline any graph other than the page/content + new Forms contract."""
    try:
        with pikepdf.open(io.BytesIO(original),attempt_recovery=False,inherit_page_attributes=False) as pdf, \
                pikepdf.open(io.BytesIO(replacement),attempt_recovery=False) as patch:
            if pdf.is_encrypted or len(pdf.pages)!=count or len(patch.pages)!=1:
                return None
            page=pdf.pages[number-1].obj
            changed=patch.pages[0].obj
            ref=owner.indirect_reference
            if (page.objgen!=(ref.idnum,ref.generation)
                    or page.get('/StructParents')!=changed.get('/StructParents')
                    or '/Resources' not in page or '/Contents' not in changed):
                return None
            resources=page.Resources
            proposed=changed.get('/Resources',{})
            if not isinstance(resources,pikepdf.Dictionary) or not isinstance(proposed,pikepdf.Dictionary):
                return None
            if set(resources.keys())-{'/XObject'} != set(proposed.keys())-{'/XObject'}:
                return None
            old=resources.get('/XObject',{})
            new=proposed.get('/XObject',{})
            if not set(old.keys())<=set(new.keys()):
                return None
            extra=set(new.keys())-set(old.keys())
            if extra:
                # Resources and XObject dictionaries may be shared across all
                # pages. Copy the two dictionaries only; reuse original fonts,
                # color spaces, marked-content properties and images by ref.
                xs=pikepdf.Dictionary({k:v for k,v in old.items()})
                for name in sorted(extra):
                    form=new[name]
                    if (not name.startswith('/FolioEdit') or not isinstance(form,pikepdf.Stream)
                            or str(form.get('/Subtype'))!='/Form'
                            or str(form.get('/FolioLayerKind'))!='/Content'
                            or form.get('/FolioLayerVersion')!=2):return None
                    xs[name]=pdf.copy_foreign(form)
                local=pikepdf.Dictionary({k:v for k,v in resources.items()})
                local.XObject=xs
                page.Resources=local
            content=changed.Contents
            if isinstance(content,pikepdf.Stream):
                page.Contents=pdf.copy_foreign(content)
            elif isinstance(content,pikepdf.Array) and all(isinstance(s,pikepdf.Stream) for s in content):
                page.Contents=pikepdf.Array([pdf.copy_foreign(s) for s in content])
            else:
                return None
            if '/Version' in patch.Root and patch.Root.get('/Version')!=pdf.Root.get('/Version'):
                pdf.Root.Version=pikepdf.Name(str(patch.Root.Version))
            output=io.BytesIO()
            pdf.save(output,fix_metadata_version=False)
            return output.getvalue()
    except (pikepdf.PdfError, ValueError, AttributeError, KeyError, TypeError, IndexError, RuntimeError):
        # A parser disagreement or a nonportable resource stays on the full
        # graph path. Failures from tag/clip validation are never caught here.
        return None
