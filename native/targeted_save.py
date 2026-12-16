"""Keep the original PDF graph when only a single page is changing.

The paragraph writer still validates every MCID against the full PdfReader.
Only its content stream and its own new Form resources are imported back.
"""
import io
import pikepdf


def content_patch(args, content):
    """Bind a verified, resource-neutral stream to an ordinary source page.

    Only an immutable registered desktop source carries a host-supplied hash.
    Forms, inherited resources, optional content, tags, older versions and
    repaired documents stay on the full writer path.
    """
    from base64 import b64encode
    digest=args.get('inspectionSourceHash')
    if not digest or not args.get('input') or not content or len(content)>2*1024**2:
        return None
    try:
        with pikepdf.open(args['input'],attempt_recovery=False,inherit_page_attributes=False) as doc:
            if doc.is_encrypted or doc.pdf_version not in ('1.4','1.5','1.6','1.7','2.0'):
                return None
            if set(doc.Root.keys())-{'/Type','/Pages','/Lang','/Metadata','/ViewerPreferences',
                    '/PageLayout','/PageMode','/Outlines','/Names','/Dests','/PageLabels','/OpenAction'}:
                return None
            number=args['page']
            pg=doc.pages[number-1].obj
            if ('/StructParents' in pg or '/StructParent' in pg or '/Resources' not in pg
                    or '/Contents' not in pg or '/Annots' in pg or not pg.objgen[0]
                    or set(pg.Resources.keys())-{'/Font','/ProcSet'}):
                return None
            if doc.get_warnings():return None
            return {'page':number,'ref':list(pg.objgen),'pages':len(doc.pages),
                    'sourceHash':digest,'data':b64encode(content).decode('ascii')}
    except (pikepdf.PdfError, OSError, ValueError, AttributeError, KeyError, IndexError, TypeError, RuntimeError):
        return None


def candidate(reader, edits):
    if not edits or reader.is_encrypted:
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
            # Narrow replacements can create a local /FolioPatch font with
            # different logical widths. Never drop that resource on import.
            if set(resources.get('/Font',{}).keys())!=set(proposed.get('/Font',{}).keys()):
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
