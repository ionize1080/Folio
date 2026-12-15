"""Edit an isolated Form instance without dropping its group or optional content.

The expanded page is private to this worker. Mark the boundary of a Do call
while PDFium exposes the object's text, then rebuild that one call after edits.
The other invocations can still use the original stream. Scope names are
process-local so input dictionaries cannot opt themselves into this transform.
"""
import hashlib
import secrets
from pypdf.generic import ContentStream, DecodedStreamObject, DictionaryObject, NameObject

N = NameObject
_KEY = N('/FolioEditViews' + secrets.token_hex(16))


def isolated(form):
    if form.get('/Subtype') != '/Form' or '/Group' not in form:
        return False
    if any(k in form for k in ('/OC','/Ref','/StructParent','/StructParents','/OPI','/PS','/F')):
        return False
    g = form.get('/Group').get_object()
    return (isinstance(g, dict) and g.get('/S') == '/Transparency'
            and g.get('/CS') in ('/DeviceGray','/DeviceRGB','/DeviceCMYK')
            and bool(g.get('/I')) and not bool(g.get('/K')))


def _data(ops, pdf):
    from content import raw_strings
    stream = ContentStream(None,pdf)
    stream.operations = [(args if op == b'INLINE IMAGE' else [raw_strings(v) for v in args],op)
                         for args,op in ops]
    return stream.get_data()


def _fingerprint(ops, pdf):
    return N('/H' + hashlib.sha256(_data(ops,pdf)).hexdigest())


def enclose(page, name, ops, aliases):
    if _KEY not in page:
        page[_KEY] = DictionaryObject()
    scopes = page[_KEY]
    key = N(str(_KEY) + '_' + str(len(scopes)))
    scopes[key] = DictionaryObject({
        N('/Object'):name, N('/Digest'):_fingerprint(ops,page.pdf),
        N('/Aliases'):DictionaryObject({v:N(k) for (_,k),v in aliases.items()})
    })
    return [([key],b'BMC'), *ops, ([],b'EMC')]


def is_scope(tag):
    return isinstance(tag, NameObject) and tag.startswith(str(_KEY)+'_')


def _rebuild(page, source, meta, body):
    from content_layers import RESOURCE_OPERATORS
    from form_compat import balanced
    if not balanced(body):
        raise ValueError('复合对象的内容边界不完整，请保留原图层')
    resources = page['/Resources']
    original = source.get('/Resources',resources).get_object()
    local = DictionaryObject(dict(original))
    aliases = meta['/Aliases']
    copied = set()
    rewritten = []
    for args, op in body:
        match = RESOURCE_OPERATORS.get(op)
        if match and args:
            kind, index = match
            key = args[index]
            if isinstance(key, NameObject):
                values = resources.get(kind, {})
                if hasattr(values,'get_object'): values=values.get_object()
                if key in aliases:
                    # Prefer the original spelling so repeated saves do not
                    # grow nested /FolioP7_* resource prefixes.
                    args = list(args)
                    args[index] = aliases[key]
                elif key in values:
                    if kind not in copied:
                        old = local.get(kind, {})
                        local[N(kind)] = DictionaryObject(dict(old.get_object() if hasattr(old,'get_object') else old))
                        copied.add(kind)
                    new = key
                    while new in local[kind] and local[kind].get(new) != values.get(key):
                        new = N(str(new)+'_')
                    local[kind][new] = values.get(key)
                    args = list(args)
                    args[index] = new
        rewritten.append((args,op))
    stream=DecodedStreamObject()
    stream.update({k:v for k,v in source.items() if k not in ('/Filter','/DecodeParms','/Length','/DL','/Resources')})
    stream[N('/Resources')] = local
    stream.set_data(_data(rewritten,page.pdf))
    return page.pdf._add_object(stream.flate_encode())


def restore(page):
    if _KEY not in page: return
    scopes = page.pop(_KEY).get_object()
    stream = ContentStream(page.get('/Contents'), page.pdf)
    resources = DictionaryObject(dict(page['/Resources']))
    xs = DictionaryObject(dict(resources['/XObject']))
    resources[N('/XObject')] = xs
    page[N('/Resources')] = resources
    out = []
    found = set()
    ops = stream.operations
    i = 0
    while i < len(ops):
        args, op = ops[i]
        if op != b'BMC' or not args or args[0] not in scopes:
            out.append((args,op)); i+=1
            continue
        marker=args[0]
        if marker in found: raise ValueError('复合对象实例重复')
        found.add(marker)
        meta=scopes[marker]
        name=meta['/Object']
        start=i+1
        i=start
        depth=1
        while i<len(ops):
            kind=ops[i][1]
            if kind in (b'BMC', b'BDC'): depth+=1
            if kind==b'EMC': depth-=1
            if not depth: break
            i+=1
        part=ops[start:i]
        if depth or len(part)<6 or [o for _,o in part[:5]]!=[b'q',b'cm',b're',b'W',b'n'] or part[-1][1]!=b'Q':
            raise ValueError('无法重建复合对象的裁剪和变换')
        if _fingerprint(part,page.pdf)!=meta['/Digest']:
            # The form dictionary supplies the Matrix and BBox on invocation.
            # Keep just its operator body; never bake the outer matrix twice.
            ref=_rebuild(page, xs[name],meta,part[5:-1])
            name=N('/FolioInstance'+str(len(found)))
            while name in xs: name=N(str(name)+'_')
            xs[name]=ref
        out.append(([name],b'Do'))
        i+=1
    if len(found)!=len(scopes):raise ValueError('未找到原复合对象的绘制位置')
    # Drop temporary aliases. A form edited on this page may still be shared
    # with a different page, so never mutate a source resource dictionary.
    aliases={key for meta in scopes.values() for key in meta['/Aliases']}
    for key,values in list(resources.items()):
        values=values.get_object()
        if isinstance(values,dict) and any(k in aliases for k in values):
            resources[key]=DictionaryObject({k:v for k,v in values.items() if k not in aliases})
    stream.operations=out
    page[N('/Contents')]=page.pdf._add_object(stream)
