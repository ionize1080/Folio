"""Source archives contain tracked files and explicitly restored, pinned assets."""
from pathlib import Path
import hashlib
import json
import subprocess
import io
import tarfile
import zipfile

def verify_git_zip(archive, checkout, commit):
    """Verify source contents, independent of Git/zlib ZIP container versions."""
    if not Path(checkout).is_dir():
        raise ValueError('Unverified Chatbox source archive: pinned checkout missing')
    actual = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=checkout, text=True).strip()
    if actual != commit:
        raise ValueError('Chatbox source revision mismatch')
    canonical = subprocess.check_output(['git', 'archive', '--format=tar', commit], cwd=checkout)
    with tarfile.open(fileobj=io.BytesIO(canonical)) as tar, zipfile.ZipFile(archive) as zipped:
        expected = {item.name: item for item in tar if item.isfile() or item.issym()}
        entries = [item for item in zipped.infolist() if not item.is_dir()]
        if len(entries) != len(expected) or {item.filename for item in entries} != set(expected):
            raise ValueError('Chatbox archive file set mismatch')
        for item in entries:
            original = expected[item.filename]
            data = original.linkname.encode('utf-8') if original.issym() else tar.extractfile(original).read()
            if item.file_size != len(data) or zipped.read(item) != data:
                raise ValueError('Chatbox source content mismatch: ' + item.filename)

# Bundled certifi public CA certificates are runtime data, not private keys.
# Pin the reviewed contents and exact path; all other PEM/key files still fail.
PUBLIC_CERTIFICATES = {
    'native/runtime/Lib/site-packages/certifi/cacert.pem':
        '9cc2a774b5198dcff14d9be1e66091f538975d867ce029a96bce15a55dfd730f',
}

def source_files(root):
    root = Path(root).resolve()
    names = subprocess.check_output(['git', 'ls-files', '-z'], cwd=root).decode().split('\0')
    allowed = {Path(n) for n in names if n}
    chatbox_source = Path('.ai-runtime/Chatbox/Chatbox-1.20.3-source.zip')
    if (root/chatbox_source).exists():
        # Git for Windows produced the second ZIP in v2.9.0. Its complete
        # file set and contents were checked with verify_git_zip at d3cd0ad.
        if hashlib.sha256((root/chatbox_source).read_bytes()).hexdigest() not in {
            '97d1218b0b94a3d35d7b657b59fd5560320317ea6cd8ee7e4e123de77911adec',
            '3a8b78668fe2ba5fb59b36335dad3defbc19e1ebf64a997a589eb8159af871f7',
        }:
            verify_git_zip(root/chatbox_source, root/'.ai-runtime/chatbox-source',
                           'd3cd0ad1e6a1127bbbf3991bb5296c181f4cbdeb')
        allowed.add(chatbox_source)
    submodule = Path('integrations/pdf-mcp-upstream')
    if submodule in allowed:
        allowed.remove(submodule)
        children = subprocess.check_output(['git','ls-files','-z'],cwd=root/submodule).decode().split('\0')
        allowed.update(submodule/Path(n) for n in children if n)

    manifest = root / 'native/models/manifest.json'
    if manifest.exists():
        for item in json.loads(manifest.read_text(encoding='utf-8')):
            rel = Path('native/models') / (item['name'] + '.onnx')
            p = root / rel
            if p.exists():
                if hashlib.sha256(p.read_bytes()).hexdigest() != item['sha256']:
                    raise ValueError('Unverified model: ' + str(rel))
                allowed.add(rel)
    # This exact optional dependency is installed by the release workflow.
    vendor = root / 'native/vendor'
    metadata = vendor / 'fonttools-4.61.1.dist-info/METADATA'
    if metadata.exists():
        text = metadata.read_text(encoding='utf-8')
        if 'Version: 4.61.1\n' not in text:
            raise ValueError('Unexpected fontTools version')
        for folder in ('fontTools', 'fonttools-4.61.1.dist-info'):
            allowed.update(p.relative_to(root) for p in (vendor/folder).rglob('*') if p.is_file())
    result = []
    for rel in sorted(allowed):
        p = root / rel
        if any(x in rel.parts for x in ('.git', '__pycache__', 'node_modules', 'dist', 'deliverables', 'release-assets')) or rel.parts[:2] == ('tests','output'):
            continue
        if p.is_symlink() or root not in p.resolve().parents:
            raise ValueError('Unsafe archive path: ' + str(rel))
        public_certificate = rel.as_posix() in PUBLIC_CERTIFICATES
        if public_certificate and hashlib.sha256(p.read_bytes().replace(b'\r\n',b'\n')).hexdigest() != PUBLIC_CERTIFICATES[rel.as_posix()]:
            raise ValueError('Unverified public certificate bundle: ' + str(rel))
        if rel.name == '.env' or rel.name.startswith('.env.') or (rel.suffix.lower() in ('.key', '.pem') and not public_certificate):
            raise ValueError('Sensitive filename in source manifest: ' + str(rel))
        if not p.is_file():
            raise ValueError('Missing tracked source: ' + str(rel))
        result.append(rel)
    return result
