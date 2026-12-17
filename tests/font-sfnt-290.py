"""Exercise sfnt rebuilding and reuse without depending on system fonts."""
from pathlib import Path
import hashlib
import io
import struct
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / 'native'), str(ROOT / 'native/vendor')]
import font_sfnt as sfnt
from browser_fonts import opentype


def glyph(flag=0x31, x=0):
    # One simple point, zero instructions. Flag 0x31 needs no displacement bytes.
    return {
        b'head': bytes(54),
        b'maxp': bytes(4) + struct.pack('>H', 1),
        b'loca': struct.pack('>HH', 0, 8),
        b'glyf': struct.pack('>hhhhhHHBx', 1, x, 0, x, 0, 0, 0, flag),
    }


class SfntRegression(unittest.TestCase):
    def setUp(self):
        sfnt._validated_outlines.clear()

    def test_damaged_bmp_cmap_discards_only_missing_glyphs_in_a_shared_table(self):
        from fontTools.ttLib import TTFont
        from fontTools.ttLib.tables._c_m_a_p import CmapSubtable

        # A..D use GIDs 1..4, E..H contain a mix of direct and absent
        # glyphs, and the terminal segment is missing its delta of 1.
        table = struct.pack('>24H',
            4, 48, 0, 6, 4, 1, 2,
            68, 72, 65535, 0, 65, 69, 65535,
            65536-64, 1, 0, 0, 4, 0, 1, 0, 9, 2)
        header = struct.pack('>HHHHIHHI', 0, 2, 0, 3, 20, 3, 1, 20)
        repaired = sfnt.prune_cmap(header + table, 4)
        offset = struct.unpack_from('>I', repaired, 8)[0]
        self.assertEqual(struct.unpack_from('>I', repaired, 16)[0], offset)
        font = TTFont()
        font.setGlyphOrder(['.notdef', 'one', 'two', 'three'])
        sub = CmapSubtable.newSubtable(4)
        sub.decompile(repaired[offset:], font)
        self.assertEqual(sub.cmap, {65: 'one', 66: 'two', 67: 'three', 69: 'two', 72: 'three'})
        self.assertEqual(sfnt.prune_cmap(repaired, 4), repaired)

    def test_cmap_sentinel_and_legacy_gids_are_valid_for_a_subset(self):
        table = struct.pack('>16H', 4, 32, 0, 4, 4, 1, 0, 65, 65535, 0, 65, 65535, 65472, 0, 0, 0)
        legacy = struct.pack('>HHH', 0, 262, 0) + bytes(range(256))
        header = struct.pack('>HHHHIHHI', 0, 2, 3, 1, 20, 1, 0, 52)
        repaired = sfnt.prune_cmap(header + table + legacy, 3)
        bmp, mac = (struct.unpack_from('>I', repaired, field)[0] for field in (8, 16))
        self.assertEqual(struct.unpack_from('>H', repaired, bmp+26)[0], 1)
        self.assertEqual(repaired[mac+6:mac+262], bytes([0, 1, 2]) + bytes(253))
        self.assertEqual(sfnt.prune_cmap(repaired, 3), repaired)
        # The repair never treats truncated offsets as valid subtable data.
        for stop in (0, 3, 11, 19, 38, 51):
            incomplete = (header + table)[:stop]
            self.assertEqual(sfnt.prune_cmap(incomplete, 3), incomplete)

    def test_cff_browser_repair_keeps_outlines_and_advances(self):
        from fontTools.fontBuilder import FontBuilder
        from fontTools.pens.recordingPen import RecordingPen
        from fontTools.pens.t2CharStringPen import T2CharStringPen
        from fontTools.ttLib import TTFont

        def snapshot(font):
            gs = font.getGlyphSet()
            result = []
            for name in font.getGlyphOrder():
                pen = RecordingPen()
                gs[name].draw(pen)
                result.append((name, font['hmtx'].metrics[name], pen.value))
            return result

        for name, expected, factor in [('Acme Book[1]/X', 'AcmeBook1X', 0),
                                       (' /%', 'FolioCFF0', 0.08),
                                       ('Italic', 'Italic', 0)]:
            with self.subTest(name=name):
                fb = FontBuilder(1000, isTTF=False)
                fb.setupGlyphOrder(['.notdef', 'A'])
                fb.setupCharacterMap({65: 'A'})
                fb.setupHorizontalMetrics({'.notdef': (500, 0), 'A': (613, 15)})
                fb.setupHorizontalHeader(ascent=800, descent=-200)
                fb.setupNameTable({'familyName': 'Acme Book', 'psName': 'AcmeBook'})
                fb.setupOS2()
                fb.setupPost()
                pen = T2CharStringPen(613, None)
                pen.moveTo((15, 0))
                pen.lineTo((300, 700))
                pen.lineTo((583, 0))
                pen.closePath()
                fb.setupCFF(name, {}, {'.notdef': T2CharStringPen(500, None).getCharString(),
                                       'A': pen.getCharString()}, {'ExpansionFactor': factor})
                source = io.BytesIO()
                fb.save(source)
                before = TTFont(io.BytesIO(source.getvalue()))
                repaired = opentype(source.getvalue())
                after = TTFont(io.BytesIO(repaired))
                cff = after['CFF '].cff
                self.assertEqual(cff.fontNames, [expected])
                self.assertEqual(after['name'].getDebugName(1), 'Acme Book')
                self.assertEqual(cff.topDictIndex[0].Private.rawDict.get('ExpansionFactor'), factor or None)
                self.assertEqual(snapshot(after), snapshot(before))
                self.assertEqual(opentype(repaired), repaired)

    def test_checksum_matches_big_endian_words_and_padding(self):
        data = bytes(range(256)) * 35
        for length in [0, 1, 2, 3, 4, 17, 531, 8654, 8959, len(data)]:
            value = data[:length]
            padded = value + bytes(-length % 4)
            reference = sum(word for word, in struct.iter_unpack('>I', padded))
            self.assertEqual(sfnt.checksum(value), reference & 0xffffffff)

    def test_repeated_repair_never_certifies_unsanitized_input(self):
        for _ in range(3):
            damaged = glyph(0xb1)
            sfnt.glyph_flags(damaged)
            self.assertEqual(damaged[b'glyf'], glyph()[b'glyf'])
            sfnt.glyph_flags(damaged)
            self.assertEqual(len(sfnt._validated_outlines), 1)

    def test_changed_offsets_format_count_and_flags_are_revalidated(self):
        sfnt.glyph_flags(glyph())
        invalid = [
            {b'loca': struct.pack('>HH', 0, 9)},
            {b'head': bytes(50) + b'\0\1\0\0'},
            {b'maxp': bytes(4) + struct.pack('>H', 2)},
            # Needs four coordinate bytes, only one remains.
            {b'glyf': glyph(0x01)[b'glyf']},
        ]
        for mutation in invalid:
            with self.assertRaises(ValueError):
                sfnt.glyph_flags({**glyph(), **mutation})
        self.assertEqual(len(sfnt._validated_outlines), 1)

    def test_cache_stays_bounded_and_does_not_retain_font_programs(self):
        for n in range(sfnt._MAX_OUTLINES + 8):
            sfnt.glyph_flags(glyph(x=n))
        self.assertEqual(len(sfnt._validated_outlines), sfnt._MAX_OUTLINES)
        for key, value in sfnt._validated_outlines.items():
            self.assertEqual([len(d) for d in key[2:]], [32, 32])
            self.assertIsNone(value)

    def test_reference_bytes_and_repeated_normalization(self):
        # Digests obtained with the previous full sfnt builder on bundled fonts.
        for name, digest in [
            ('DejaVuSans.ttf', 'ae7b7855e115a5966d8b1b3f80f254ccc117ec86f9965e202ee2940453837280'),
            ('NotoSansSC.ttf', '6cb746ac88af5d8ecc6e79f1c80c2d51e3c3632c1b8b68d259ad2833976d76bd'),
        ]:
            original = (ROOT / 'native/fonts' / name).read_bytes()
            result = sfnt.normalize(original)
            self.assertEqual(hashlib.sha256(result).hexdigest(), digest)
            self.assertEqual(sfnt.checksum(result), 0xb1b0afba)
            self.assertEqual(sfnt.normalize(result), result)


if __name__ == '__main__':
    unittest.main()
