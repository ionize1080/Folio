"""Bounded, instance-local expansion of ordinary text-bearing Forms.

Keep transparency, tagged content and complex optional groups opaque. Each Do
gets its own resource namespace; never modify a shared Form stream or dictionary.
ISO 32000-1 8.10: implicit save/restore, Matrix, BBox and local resources.
"""
import io, math
from pypdf import PdfReader
from pypdf.errors import PdfReadError
from pypdf.generic import NameObject, DictionaryObject, FloatObject
from clip_contract import source_content

MAX_DEPTH = 16
MAX_OPERATIONS = 200000
MAX_INSTANCES = 256
MAX_EDIT_INSTANCES = 4096
MAX_ALIASES = 65536
WRAPPER_OPS = {b'q', b'Q', b'cm', b'Do', b'BT', b'ET', b'Td', b're', b'W', b'n'}
PROTECTED = ('/Group', '/OC', '/Ref', '/StructParent', '/StructParents', '/OPI', '/PS')
SHOWS = (b'Tj', b'TJ', b"'", b'"')
PATH_BUILD = (b'm', b'l', b'c', b'v', b'y', b're', b'h', b'W', b'W*')
PATH_END = (b'n', b'S', b's', b'f', b'F', b'f*', b'B', b'B*', b'b', b'b*')


def exceeds_form_budget(data, remaining):
    """Stop parsing large plots once even their operator count exceeds the limit.

    Count PDF operators with qpdf, not substrings in text, comments or image
    bytes. The ordinary expansion still verifies the complete pypdf operation
    list. A failed preflight must not change whether a Form is editable.
    """
    if remaining < 0:
        return True
    if len(data) < 1024 * 1024:
        return False
    import pikepdf
    inline = b'BI' in data

    class Exhausted(Exception):
        pass

    class Count(pikepdf.StreamParser):
        def handle_object(self, obj, offset, length):
            nonlocal remaining
            if isinstance(obj, pikepdf.Operator):
                # pypdf combines BI ... ID ... EI into one INLINE IMAGE.
                if inline and str(obj) in ('ID', 'EI'):
                    return
                remaining -= 1
                if remaining < 0:
                    raise Exhausted

        def handle_eof(self):
            pass

    try:
        with pikepdf.Pdf.new() as pdf:
            pikepdf.Object._parse_stream(pdf.make_stream(data), Count())
    except Exhausted:
        return True
    except (pikepdf.PdfError, AttributeError, RuntimeError, TypeError, ValueError):
        pass
    return False


def plain(form):
    return form.get('/Subtype') == '/Form' and not any(k in form for k in PROTECTED)


def simple_ocg(form):
    """An indirect OCG on a text Form can be represented by /OC ... BDC.

    Keep membership dictionaries, nested visibility expressions and all
    other protected containers in their original streams.
    """
    if form.get('/Subtype') != '/Form' or '/OC' not in form or any(k in form for k in PROTECTED if k!='/OC'):
        return None
    ref = form.get('/OC')
    if not hasattr(ref,'idnum'): return None
    group = ref.get_object()
    return ref if isinstance(group, dict) and group.get('/Type')=='/OCG' and '/Name' in group else None


def balanced(ops, foreign=False, orphan_mcids=False, optional_resources=None, *, allow_open_tail=False):
    depth = text = marked = 0
    for args, op in ops:
        if op == b'q': depth += 1
        elif op == b'Q':
            depth -= 1
            if depth < 0: return False
        elif op == b'BT':
            if text: return False
            text = 1
        elif op == b'ET':
            if not text: return False
            text = 0
        elif op in (b'BDC', b'BMC'):
            if (optional_resources is not None and op==b'BDC' and len(args)==2 and
                    args[0]=='/OC' and isinstance(args[1],NameObject) and args[1] in optional_resources):
                prop=optional_resources[args[1]].get_object()
                if isinstance(prop,dict) and prop.get('/Type') in ('/OCG','/OCMD'):
                    marked+=1
                    continue
            protected = ('/Alt','/E') if orphan_mcids else ('/Alt','/E','/MCID')
            if foreign and (not args or args[0] == '/OC' or (op == b'BDC' and (len(args) < 2 or not isinstance(args[1], dict) or any(k in args[1] for k in protected)))): return False
            marked += 1
        elif op == b'EMC':
            marked -= 1
            if marked < 0: return False
        elif op in (b'Tj', b'TJ', b"'", b'"') and not text: return False
        elif op == b'INLINE IMAGE' and foreign: return False  # Inline CS names need a separate parser.
    return not text and (not (depth or marked) or (allow_open_tail and not foreign))


def _finish_abandoned_widget_path(ops):
    """End an unfinished path in an isolated, flattened /Tx appearance.

    A few producers emit 're W BT ... ET Q' with no path-ending operator.
    The W never takes effect (ISO 32000-2, 8.5.4). Adding n *after* W
    would incorrectly clip text at the edge. In the private expansion,
    replace the abandoned W with n so it cannot consume the next Form's
    BBox or keep a replacement paragraph opaque on reopening.
    """
    if (len(ops)<11 or [op for _,op in ops[:6]]!=[b'q',b'BMC',b'q',b're',b'W',b'BT']
            or ops[1][0]!=['/Tx'] or len(ops[3][0])!=4 or ops[4][0]
            or [op for _,op in ops[-4:]]!=[b'ET',b'Q',b'EMC',b'Q']):
        return
    allowed=(b'Tf',b'g',b'rg',b'k',b'Td',b'Tm',b'Tc',b'Tw',b'Tz',b'TL',b'Ts',b'T*',*SHOWS)
    if all(op in allowed for _,op in ops[6:-4]) and any(op in SHOWS for _,op in ops[6:-4]):
        ops[4]=([],b'n')


def expand_page(page, *, foreign=True, edit_view=False, private_page=False):
    from form_scopes import enclose, isolated
    from content_layers import eligible, RESOURCE_OPERATORS
    from content import raw_strings
    resources = page.get('/Resources', DictionaryObject()).get_object()
    original = source_content(page.get('/Contents'), page.pdf)
    if len(original.operations) > MAX_OPERATIONS: return False
    if not balanced(original.operations):
        # Some readers accept a final unclosed q or marked-content sequence.
        # Expanding our own balanced, isolated edit in situ leaves those exact
        # enclosing states untouched. Do not infer missing Q/EMC operators,
        # admit a stray closer, or expand foreign artwork on such a page.
        if not edit_view or not balanced(original.operations,allow_open_tail=True): return False
        foreign=False
    # Many TeX-produced papers wrap the body in a Form, then add just a
    # folio or copyright line on the page. Leave graphic-only Forms intact.
    untagged = foreign and '/StructTreeRoot' not in page.pdf.root_object and not any(k in page for k in ('/StructParents', '/StructParent'))
    wrappers = untagged and all(op in WRAPPER_OPS for _, op in original.operations)
    destination = DictionaryObject(dict(resources))
    serial = outside = aliases = 0
    copied = set()
    oversized = set()
    budget = len(original.operations)

    def emit(ops, scope, ancestors, depth, allow_external=False):
        nonlocal serial, outside, budget, aliases
        out = []; text = marked = 0; path = False
        xs = scope.get('/XObject', {})
        xs = xs.get_object() if hasattr(xs, 'get_object') else xs
        for args, op in ops:
            if op == b'BT': text += 1
            elif op == b'ET': text -= 1
            elif op in (b'BMC',b'BDC'): marked += 1
            elif op == b'EMC': marked -= 1
            elif op in PATH_BUILD: path = True
            elif op in PATH_END: path = False
            ref = xs.get(args[0]) if op == b'Do' and args else None
            form = ref.get_object() if ref is not None else None
            owned = form is not None and eligible(form)
            scoped = edit_view and allow_external and not depth and form is not None and '/Resources' in form
            group = simple_ocg(form) if scoped else None
            transparency = scoped and isolated(form)
            # q/Q do not save a partially constructed current path. A BBox
            # clip here would consume it. Also respect enclosing semantics.
            external = allow_external and not path and not marked and form is not None and (plain(form) or group is not None or transparency) and '/FolioLayerKind' not in form
            identity = (ref.idnum, ref.generation) if hasattr(ref, 'idnum') else id(form)
            # Generated one-cell edits can number in the thousands on a
            # single tax form. Leave the foreign Form limit independent.
            if (not (owned or external) or text or path or depth >= MAX_DEPTH or identity in ancestors
                    or (serial-outside >= MAX_EDIT_INSTANCES if owned else outside >= MAX_INSTANCES)):
                out.append((args, op)); continue
            matrix = list(form.get('/Matrix', [1,0,0,1,0,0])); box = list(form.get('/BBox', []))
            if len(matrix) != 6 or len(box) != 4 or not all(math.isfinite(float(v)) for v in matrix + box):
                out.append((args, op)); continue
            a,b,c,d,_,_ = map(float, matrix)
            if abs(a*d-b*c) < 1e-12 or float(box[2]) <= float(box[0]) or float(box[3]) <= float(box[1]):
                out.append((args, op)); continue
            local = form.get('/Resources', scope).get_object()
            colors = local.get('/ColorSpace', {})
            colors = colors.get_object() if hasattr(colors, 'get_object') else colors
            if any(k in colors for k in ('/DefaultRGB', '/DefaultCMYK', '/DefaultGray')):
                out.append((args, op)); continue
            # The remaining budget only decreases. Repeated uses of a plot
            # must not tokenize its many megabytes on every Do instruction.
            try:
                skip = identity in oversized or (hasattr(form, 'get_data') and
                        exceeds_form_budget(form.get_data(), MAX_OPERATIONS-budget-7))
                if not skip:
                    content = source_content(form, page.pdf)
                    # ContentStream parses its operands lazily. Complete that
                    # step before committing any new resources or scope ids.
                    _ = content.operations
            except (NotImplementedError, PdfReadError, ValueError, OverflowError, IndexError):
                # An unrelated Form with a vendor filter can share the page
                # with an editable paragraph. Preserve this Do and its resource
                # verbatim instead of discarding every other expansion.
                skip = True
            if skip:
                oversized.add(identity)
                out.append((args, op)); continue
            if external and (not wrappers or group is not None or transparency):
                children=local.get('/XObject',{})
                children=children.get_object() if hasattr(children,'get_object') else children
                content_names={k for k,v in children.items() if eligible(v.get_object())
                               and v.get_object().get('/FolioLayerKind')=='/Content'}
                # After saving, a replacement paragraph is itself a Folio Form.
                # The last original Tj may already have been removed.
                if not any(o in SHOWS or (o==b'Do' and ar and ar[0] in content_names)
                           for ar,o in content.operations):
                    out.append((args, op)); continue
                if group is not None and any((o==b'Do' and (not ar or ar[0] not in content_names))
                      or o==b'sh' for ar,o in content.operations):
                    out.append((args, op)); continue
            # External expansion requires an untagged document/page and plain
            # Forms at every level. MCIDs here have no structure-tree owner.
            # Drop only these unlinked identifiers in the expanded copy; retain
            # marked-content boundaries, language and ActualText semantics.
            orphan_mcids = external and wrappers
            optional = local.get('/Properties') if group is not None else None
            if optional is not None:optional=optional.get_object()
            if budget + len(content.operations) + 7 > MAX_OPERATIONS or not balanced(content.operations, foreign=external, orphan_mcids=orphan_mcids,optional_resources=optional):
                out.append((args, op)); continue
            # A retained resource-less child would inherit renamed page resources.
            # Reject this scope instead of silently resolving it against another Form.
            child_xs = local.get('/XObject', {})
            child_xs = child_xs.get_object() if hasattr(child_xs, 'get_object') else child_xs
            if any(o == b'Do' and ar and ar[0] in child_xs and child_xs[ar[0]].get_object().get('/Subtype') == '/Form' and '/Resources' not in child_xs[ar[0]].get_object() for ar,o in content.operations):
                out.append((args, op)); continue
            # Snapshot direct dictionaries before adding aliases. Resource-
            # less wrappers can inherit the destination itself. They need
            # a private copy even after a previous expansion of this kind.
            tables = [(kind,values.get_object()) for kind,values in local.items()]
            alias_count = sum(len(v) for _,v in tables if isinstance(v,dict))
            if aliases+alias_count>MAX_ALIASES:
                out.append((args,op));continue
            aliases+=alias_count
            serial += 1; instance = serial; budget += len(content.operations) + 7
            if not owned:outside+=1
            renames = {}
            for kind, values in tables:
                if not isinstance(values, dict): continue
                old = destination.get(kind, {})
                old = old.get_object() if hasattr(old, 'get_object') else old
                if kind not in copied or values is old:
                    dest = DictionaryObject(dict(old)); destination[kind] = dest
                    copied.add(kind)
                else:
                    dest=old
                for name, value in values.items():
                    stem = '/FolioP7_%d_%s' % (instance, str(name).lstrip('/'))
                    candidate = NameObject(stem); suffix = 0
                    while candidate in dest:
                        suffix += 1; candidate = NameObject(stem + '_' + str(suffix))
                    dest[candidate] = value; renames[(str(kind), str(name))] = candidate
            # Recursion only through another wrapper scope; arbitrary inner groups
            # remain intact. Rename outer operators before appending inner results.
            nested = external and all(o in WRAPPER_OPS for _,o in content.operations)
            rewritten = []
            for values, operator in content.operations:
                if operator == b'INLINE IMAGE':
                    rewritten.append((values, operator)); continue
                values = list(values)
                if orphan_mcids and operator == b'BDC' and len(values) > 1 and isinstance(values[1], dict) and '/MCID' in values[1]:
                    values[1] = DictionaryObject({k:v for k,v in values[1].items() if k != '/MCID'})
                if operator in RESOURCE_OPERATORS:
                    kind, index = RESOURCE_OPERATORS[operator]
                    if (len(values) > index if index >= 0 else bool(values)) and isinstance(values[index], NameObject):
                        values[index] = renames.get((kind, str(values[index])), values[index])
                rewritten.append((values, operator))
            if external:
                _finish_abandoned_widget_path(rewritten)
            scoped = scoped and external and (not wrappers or group is not None or transparency)
            begin = len(out)
            out.extend([([], b'q'), ([FloatObject(v) for v in matrix], b'cm'),
                ([FloatObject(box[0]), FloatObject(box[1]), FloatObject(box[2]-box[0]), FloatObject(box[3]-box[1])], b're'), ([], b'W'), ([], b'n')])
            # Preserve verified generated-Form provenance across the expanded
            # stream. A FolioText property alone does not authorize escaping a
            # paragraph's internal layout clip on the next edit.
            reflowable = owned and form.get('/FolioLayerKind') == '/Content'
            if reflowable: out.append(([NameObject('/FolioOwnedContent')], b'BMC'))
            # The renamed scope resolves calls deterministically; all resource
            # dictionaries are local copies, including repeated same-page calls.
            out.extend(emit(rewritten, destination, ancestors + (identity,), depth + 1, nested))
            if reflowable: out.append(([], b'EMC'))
            out.append(([], b'Q'))
            if scoped:
                out[begin:] = enclose(page,args[0],out[begin:],renames)
        return out

    output = emit(original.operations, resources, (), 0, untagged)
    if not serial: return False
    # Inline image operands are a {settings, data} mapping, not an array.
    original.operations = [(values if op == b'INLINE IMAGE' else [raw_strings(v) for v in values], op) for values,op in output]
    page[NameObject('/Resources')] = destination
    page[NameObject('/Contents')] = original if private_page else page.pdf._add_object(original)
    return True


def _private_copy(data, page):
    """Import only the rewritten resource dictionary and stream into a view.

    The input here is a private one-page buffer freshly serialized by qpdf.
    Its reference numbers are identical in both readers. It can still contain
    thousands of indirect objects, including font programs and width arrays.
    Leave all of those with qpdf, including the original Form invocations.
    """
    import pikepdf
    from pypdf.generic import IndirectObject, ArrayObject, StreamObject
    from pdf_writer import SourceFloat
    before = set(page)
    if not expand_page(page, edit_view=True, private_page=True):
        return data
    with pikepdf.open(io.BytesIO(data), attempt_recovery=False) as pdf:
        dest = pdf.pages[0].obj
        src = page.indirect_reference
        if dest.objgen != (src.idnum,src.generation):
            raise ValueError('预览页面引用不一致')

        def copy(value):
            if isinstance(value, IndirectObject):
                if value.pdf is not page.pdf:
                    raise ValueError('预览资源来自其他文档')
                return pdf.get_object(value.idnum, value.generation)
            if isinstance(value, StreamObject):
                raise ValueError('预览资源缺少间接引用')
            if isinstance(value, DictionaryObject):
                return pikepdf.Dictionary({str(k):copy(v) for k,v in value.items()})
            if isinstance(value, ArrayObject):
                return pikepdf.Array([copy(v) for v in value])
            if isinstance(value, NameObject):
                return pikepdf.Name(str(value))
            out = io.BytesIO()
            (SourceFloat(value) if isinstance(value,FloatObject) else value).write_to_stream(out)
            return pikepdf.Object.parse(out.getvalue())

        for key in set(page) - before | {'/Resources'}:
            if key != '/Contents':
                dest[str(key)] = copy(page.raw_get(key))
        dest.Contents = pdf.make_stream(page['/Contents'].get_data())
        output = io.BytesIO()
        pdf.save(output)
        return output.getvalue()


def reopen(data, numbers, *, edit_view=False, private_page=False):
    from form_scopes import isolated
    from pdf_writer import clone_document
    from pypdf.errors import PdfReadError
    try:
        reader = PdfReader(io.BytesIO(data))
    except PdfReadError as exc:
        if not edit_view or 'xref' not in str(exc).lower():raise
        from qpdf_tools import indexed_edit_source
        verified=indexed_edit_source(data)
        if verified is None:raise
        data=verified
        reader=PdfReader(io.BytesIO(data))
    # Avoid a full clone for ordinary PDFs without eligible page-level calls.
    wanted = sorted(set(n for n in numbers if isinstance(n,int) and 1 <= n <= len(reader.pages)))
    selected = []
    from content_layers import eligible
    tagged='/StructTreeRoot' in reader.root_object
    for n in wanted:
        pg = reader.pages[n-1]; scope = pg.get('/Resources', {})
        scope = scope.get_object() if hasattr(scope,'get_object') else scope
        xs = scope.get('/XObject', {}); xs = xs.get_object() if hasattr(xs,'get_object') else xs
        external=not tagged and '/StructParents' not in pg and '/StructParent' not in pg
        if any(eligible(obj) or (external and (plain(obj) or (edit_view and
                (simple_ocg(obj) is not None or isolated(obj)))))
               for obj in (ref.get_object() for ref in xs.values())): selected.append(n)
    if not selected: return data
    if private_page and edit_view and len(reader.pages)==1 and not reader.is_encrypted:
        try:
            return _private_copy(data, reader.pages[0])
        except Exception:
            # Discard all temporary page changes, including scope metadata.
            reader = PdfReader(io.BytesIO(data))
    writer = clone_document(reader); changed = False
    for n in selected:
        try:
            changed = expand_page(writer.pages[n-1],edit_view=edit_view) or changed
        except NotImplementedError:
            # A foreign, undecodable stream is not a candidate for expansion.
            # The original page still supports annotations and new content.
            continue
    if not changed: return data
    output = io.BytesIO(); writer.write(output); return output.getvalue()
