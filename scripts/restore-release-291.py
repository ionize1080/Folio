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

def restore(archive):
    with archive.open('rb') as stream:
        if hashlib.file_digest(stream, 'sha256').hexdigest() != '31b3b813d20d34b8a209c365cc77829ec4d55697c8ef7f02984b680f7d0e6ce2':
            raise ValueError('Unexpected dependency archive')
    subprocess.run(['git','diff','--exit-code',base,'HEAD','--','integrations',
                    'native/runtime-lock.json', *[p for p in folders if p.startswith('native/')]],
                   cwd=root,check=True)
    counts = dict.fromkeys(folders, 0)
    with zipfile.ZipFile(archive) as z:
        for item in z.infolist():
            if item.is_dir() or not item.filename.startswith(prefix):
                continue
            name = item.filename[len(prefix):]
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
    restore(Path(sys.argv[1]))
