"""Restore only unchanged build dependencies from the pinned v2.9.0 ZIP."""
import hashlib
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile

root = Path(__file__).resolve().parents[1]
base = 'c5627dbb10dbe74571715f74366908fc451a14f4'
prefix = 'Folio-PDF-Studio/resources/'
folders = {
    'Chatbox/': '.ai-runtime/Chatbox',
    'pdf-runtime/': '.ai-runtime/pdf-runtime',
    'creative/': '.creative-web',
    **{f'native/{d}/': f'native/{d}' for d in ('runtime','licenses','vendor','engines','models')},
}

def restore(archive, *, rebuild_chatbox=False):
    with archive.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != '31b3b813d20d34b8a209c365cc77829ec4d55697c8ef7f02984b680f7d0e6ce2':
            raise ValueError('Unexpected dependency archive')
    # These sources are compiled from this commit when requested. All upstream
    # pins, lockfiles, native engines and copied dependencies remain identical.
    compiled = ('continuation.js','controls.js','instructions.txt','services.ts',
                'profile.cjs','stdio.cjs','tool-schema.cjs')
    exclusions = [f':(exclude)integrations/chatbox/{name}' for name in compiled] if rebuild_chatbox else []
    subprocess.run(['git','diff','--exit-code',base,'HEAD','--','integrations',
                    'native/runtime-lock.json', *[p for p in folders if p.startswith('native/')], *exclusions],
                   cwd=root,check=True)
    counts = dict.fromkeys(folders, 0)
    with zipfile.ZipFile(archive) as z:
        for item in z.infolist():
            if item.is_dir() or not item.filename.startswith(prefix):
                continue
            name = item.filename[len(prefix):]
            if rebuild_chatbox and (name.startswith('Chatbox/native/dist/')
                    or name in {'Chatbox/'+p for p in (*compiled,'provenance.json')}):
                continue
            for folder, dest in folders.items():
                if name.startswith(folder):
                    target = (root / dest / name[len(folder):]).resolve()
                    if root / dest not in target.parents:
                        raise ValueError(name)
                    # Never replace files supplied by the source checkout.
                    if not target.exists():
                        target.parent.mkdir(parents=True, exist_ok=True)
                        with z.open(item) as src, target.open('xb') as dst:
                            shutil.copyfileobj(src, dst, 1024 * 1024)
                        counts[folder] += 1
                    break
    print('Restored dependencies', counts)

if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('archive',type=Path)
    parser.add_argument('--rebuild-chatbox',action='store_true')
    options = parser.parse_args()
    restore(options.archive,rebuild_chatbox=options.rebuild_chatbox)
    if options.rebuild_chatbox:
        import json
        pin=json.loads((root/'integrations/chatbox/upstream.json').read_text(encoding='utf8'))
        source=root/'.ai-runtime/chatbox-source'
        if not source.exists():
            subprocess.run(['git','clone','--depth','1','--branch','v'+pin['version'],
                            pin['repository'],str(source)],cwd=root,check=True)
        # build-chatbox-source validates the pinned commit and upstream anchors.
        subprocess.run(['node','scripts/build-chatbox-source.cjs'],cwd=root,check=True)
