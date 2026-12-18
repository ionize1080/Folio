"""A snug paragraph should warn for visible overset, never just line metrics."""
import base64
import sys
from pathlib import Path
from unittest.mock import patch

import fitz
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'native'))
from story import layout, fit_frame
from text_semantics import _generated_encoding, _identity_maps

frame = dict(x=40, y=50, width=100, height=14)
base = dict(text='数字 2026', size=12, frame=frame, pageWidth=300, pageHeight=400,
            lineHeight=1.15, align='left', color='#000000', allowOverflow=True,
            layoutMode='reflow')


def check(result, text):
    assert result['mappingComplete'] and not result['overflow']
    assert result['glyphs'] and '<svg' in result['svg']
    with fitz.open(stream=base64.b64decode(result['fragment']), filetype='pdf') as doc:
        assert ''.join(doc[0].get_text().split()) == ''.join(text.split())


normal = layout(base)
check(normal, base['text'])
assert min(g['y'] for g in normal['glyphs']) < frame['y'] - .5
assert not normal['frameOverset']
assert fit_frame(base)['fitted']['percent'] == 100
assert base['size'] == 12 and frame['height'] == 14

for bounds in (None, [0, 0, 0, 0], [float('nan'), 0, 1, 1]):
    with patch('fit_ink.ink', return_value=bounds):
        assert layout(base)['frameOverset']
with patch('fit_ink.ink', side_effect=ValueError('unmeasurable')):
    assert layout(base)['frameOverset']

for opts in (dict(text='下沿\n超框'), dict(text='LongUnbreakableToken'),
             dict(frame={**frame, 'height':8}), dict(lineHeight=1.0)):
    m = {**base, **opts}
    result = layout(m)
    check(result, m['text'])
    assert result['frameOverset']

for style in (dict(bold=True), dict(italic=True), dict(runs=[dict(start=3, end=7, italic=True)])):
    model = {**base, **style, 'frame':{**frame, 'height':55}, 'lineHeight':1.5}
    check(layout(model), model['text'])


def identity(value):
    cmap = DecodedStreamObject()
    cmap.set_data(b'% CMap\n' * 640 + b'1 beginbfchar\n<0001> <' + value +
                  b'>\nendbfchar\n')
    return DictionaryObject({NameObject('/Encoding'): NameObject('/Identity-H'),
                             NameObject('/Subtype'): NameObject('/Type0'),
                             NameObject('/ToUnicode'): cmap})


# A repeated font name or CID cannot reuse a different Unicode destination.
_identity_maps.clear()
a = identity(b'7532')
assert _generated_encoding(a)[1]['\x01'] == '甲'
assert _generated_encoding(a) is _generated_encoding(identity(b'7532'))
assert _generated_encoding(identity(b'4e59'))[1]['\x01'] == '乙'
assert _generated_encoding(identity(b'd83dde00'))[1]['\x01'] == '😀'
assert len(_identity_maps) == 2
print('Passed visible ink, full-size fit, style output and CMap identity checks.')
