"""Exercise sfnt rebuilding and reuse without depending on system fonts."""
from pathlib import Path
import hashlib
import struct
import sys
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT / 'native'), str(ROOT / 'native/vendor')]
import font_sfnt as sfnt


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
