"""Minimum versions for reachable graphics features; no blanket version bump."""
from pypdf.generic import NameObject,ArrayObject


def _actual_text(content):
    value=content.get_object() if hasattr(content,'get_object') else content
    for item in (value if isinstance(value,ArrayObject) else (value,)):
        stream=item.get_object() if hasattr(item,'get_object') else item
        if not hasattr(stream,'get_data'):continue
        try:
            if b'/ActualText' in stream.get_data():return True
        except NotImplementedError:
            # An opaque original stream contributes no new evidence about
            # the minimum version. Keep its dictionary and payload intact.
            continue
    return False

def graphics_version(pages,minimum=(1,0)):
    required=minimum;seen=set();pending=[];remaining=100000
    def obj(value):return value.get_object() if hasattr(value,'get_object') else value
    def group(value):
        value=obj(value)
        return isinstance(value,dict) and value.get('/S')=='/Transparency'
    for page in pages:
        if required<(1,4) and _actual_text(page.get('/Contents')):required=(1,4)
        if group(page.get('/Group',{})):required=max(required,(1,4))
        pending.append(page.get('/Resources',{}))
    while pending:
        scope=obj(pending.pop())
        if not isinstance(scope,dict):continue
        ref=getattr(scope,'indirect_reference',None)
        ident=(ref.idnum,ref.generation) if ref else id(scope)
        if ident in seen:continue
        seen.add(ident);remaining-=1
        if remaining<0:raise ValueError('PDF 图形资源超过安全分析预算')
        for kind in ('/XObject','/ExtGState','/Properties'):
            values=obj(scope.get(kind,{}))
            if not isinstance(values,dict):continue
            for ref in values.values():
                value=obj(ref)
                if not isinstance(value,dict):continue
                if required<(1,4) and ('/ActualText' in value or
                        (value.get('/Subtype')=='/Form' and _actual_text(value))):required=(1,4)
                if group(value.get('/Group',{})) or any(k in value for k in ('/SMask','/BM','/ca','/CA')):required=max(required,(1,4))
                if '/OC' in value or value.get('/Type') in ('/OCG','/OCMD'):return max(required,(1,5))
                if '/Resources' in value:pending.append(value['/Resources'])
    return required


def ensure_version(writer):
    def version(value):
        try:return tuple(int(n) for n in str(value).replace('%PDF-','').strip('/').split('.'))
        except ValueError:return (1,0)
    header=writer.pdf_header
    if isinstance(header,bytes):header=header.decode('ascii')
    effective=max(version(header),version(writer._root_object.get('/Version','/1.0')))
    # Optional content is the newest feature inspected by graphics_version.
    # Modern documents need no walk over unrelated pages or compressed Forms.
    if effective>=(1,5):return
    required=graphics_version(writer.pages,effective)
    if required>effective:
        writer._root_object[NameObject('/Version')]=NameObject('/%d.%d'%required)
