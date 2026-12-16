"""Only split a text object when both line matrices and inherited state are known."""
from pathlib import Path
from types import SimpleNamespace
import sys
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'native'))
from text_advance import earlier_paint_site, shared_line_site


class SharedLineSite(unittest.TestCase):
    def setUp(self):
        self.ops = [
            ([], b'BT'), (['/F1', 10], b'Tf'), ([10, 90], b'TD'), (['Title'], b'Tj'),
            ([0, -12], b'TD'), (['First'], b'Tj'), ([0, -12], b'Td'), (['Second'], b'Tj'),
            (['/F2', 8], b'Tf'), ([20, -15], b'TD'), (['Next'], b'Tj'), ([], b'ET'),
        ]
    def site(self, indices=(5, 7), extra=None):
        entries = [{'at': i, 'begin': 0, 'end': 11, **(extra or {})} for i in indices]
        return shared_line_site(SimpleNamespace(operations=self.ops), entries)
    def test_matrices_and_form_inheritance(self):
        anchor, replay, state = self.site()
        self.assertEqual(anchor, 4)
        self.assertEqual(replay, [([10, 90], b'Td'), ([0, -12], b'Td')])
        self.assertEqual(dict((op, args) for args, op in state), {b'Tf': ['/F2', 8], b'TL': [15]})
    def test_interleaved_marked_and_trailing_text(self):
        self.assertIsNone(self.site((3, 7)))
        self.assertIsNone(self.site((10,)))
        self.assertIsNone(self.site(extra={'structureScopes': [{'mcid': 1}]}))

    def test_earlier_show_preserves_relative_lines_and_respects_tags_and_clipping(self):
        self.ops[6] = ([0.2,0.3,0.4], b'rg')
        def site(**opts):
            entries = [dict(at=5,begin=0,end=11,**opts)]
            return earlier_paint_site(SimpleNamespace(operations=self.ops), entries, {})
        anchor, commands, reset = site()
        self.assertEqual(anchor, 4)
        self.assertEqual(commands, [([10,90], b'Td'),([0,-12], b'Td')])
        self.assertIn(([100], b'Tz'), reset)
        self.assertIsNone(site(semanticScopes=[{}]))
        self.assertIsNone(site(structureScopes=[{}]))
        self.ops[6] = ([4], b'Tr')
        self.assertIsNone(site())
    def test_clipping_and_ambiguous_cursor_are_left_alone(self):
        self.ops[1] = ([7], b'Tr')
        self.assertIsNone(self.site())
        self.ops[1] = (['/F1', 10], b'Tf')
        self.ops[4] = ([['ignored']], b'TJ')
        self.assertIsNone(self.site())

    def test_isolated_labels_can_replay_absolute_position_only(self):
        tm=([.8,.6,-.6,.8,30,42],b'Tm')
        self.ops[2]=([1,0,0,1,10,90],b'Tm')
        self.ops[4]=tm
        self.ops[6]=([100],b'Tz')
        self.ops[9]=([1,0,0,1,20,18],b'Tm')
        self.assertEqual(self.site((5,)),(4,[tm],[]))
        self.assertIsNone(self.site((7,)))
        for args, op in (([],b'T*'), ([0,-15],b'Td'), ([0,-12],b'TD'),
                         (['Tail'],b"'"), ([1,2,'Tail'],b'"')):
            self.ops[6]=(args,op)
            self.assertEqual(self.site((5,)),(4,[tm],[]))
            if op in (b'Td', b'TD'):
                # The general line-start path may replay a relative move,
                # but replaying only the preceding Tm would lose that move.
                self.assertEqual(self.site((7,))[1][-2:], [tm,(args,b'Td')])
            else:
                self.assertIsNone(self.site((7,)))
            self.ops[5]=([15],b'TL')
            self.assertIsNone(self.site((7,)))
            self.ops[5]=(['First'],b'Tj')
        for op in (b'Tr',b'BDC',b'gs'):
            self.ops[6]=([5],op)
            self.assertIsNone(self.site((5,)))


if __name__ == '__main__':
    unittest.main()
