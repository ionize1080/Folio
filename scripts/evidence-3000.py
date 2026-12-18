"""Write release evidence only after all required checks have passed."""
import hashlib
import json
import os
from pathlib import Path

from release_transport import gh

repo = os.environ['GITHUB_REPOSITORY']
sha = os.environ['GITHUB_SHA']
run = os.environ['GITHUB_RUN_ID']
out = Path('deliverables')
prefix = 'Folio-PDF-Studio-3.0.0'


def api(endpoint):
    return json.loads(gh('api', f'repos/{repo}/actions/{endpoint}'))


ci = api(f'workflows/ci.yml/runs?branch=main&event=push&head_sha={sha}')
accepted = [r for r in ci['workflow_runs'] if r['head_sha'] == sha and r['conclusion'] == 'success']
if not accepted:
    raise RuntimeError('Core acceptance must pass for this exact commit')
jobs = api(f'runs/{run}/jobs?per_page=100')['jobs']
expected = {'Build Windows and source archives'}
expected.update('Windows ZIP / ' + name for name in '1 2 3 4 5 6 documents navigation editor updater review recognition bookmarks chapters bookmark-links prepress languages'.split())
expected.update('Public PDF / ' + name for name in '1 2 3 4 incremental save bookmarks'.split())
passed = {j['name']: j['html_url'] for j in jobs if j['conclusion'] == 'success'}
if expected - passed.keys():
    raise RuntimeError(f'Missing successful jobs: {expected - passed.keys()}')
report = json.loads((out / 'package-report.json').read_text())
if report['version'] != '3.0.0.0':
    raise ValueError('Incorrect package version')
evidence = {
    'version': '3.0.0',
    'sourceCommit': sha,
    'windowsActionsRun': f'https://github.com/{repo}/actions/runs/{run}',
    'coreAcceptance': accepted[0]['html_url'],
    'passedJobs': passed,
    'staticPackageInspection': report,
    'archives': json.loads((out / f'{prefix}-SHA256.json').read_text()),
}
validation = out / f'{prefix}-validation.json'
validation.write_text(json.dumps(evidence, indent=2) + '\n', encoding='utf8')
with (out / f'{prefix}-SHA256.txt').open('a', encoding='utf8') as checksums:
    checksums.write(f'{hashlib.sha256(validation.read_bytes()).hexdigest()}  {validation.name}\n')
notes = []
for suffix in ('', '.zh-Hans'):
    lines = Path(f'docs/RELEASE-3.0.0{suffix}.md').read_text(encoding='utf8').splitlines()
    notes.append('\n'.join(lines[4:]))
base = f'https://github.com/{repo}/blob/v3.0.0/docs/RELEASE-3.0.0'
notes.append(f'[English]({base}.md) · [简体中文]({base}.zh-Hans.md) · [繁體中文]({base}.zh-Hant.md)')
notes.append(f'Download **{prefix}-portable-win-x64.zip**, extract the full folder and run **Folio.exe**. Windows x64, unsigned.')
(out / 'release-notes.md').write_text('\n\n'.join(notes) + '\n', encoding='utf8')
