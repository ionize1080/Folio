"""Read-only dictionary round trip and UTF-16 range regression."""
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"native"))

import bookmark_spelling as spell


class LocalProof(unittest.TestCase):
    def test_whole_words_and_offsets_only(self):
        def errors(dll, checker, text):
            self.assertEqual(text, "𐐀a\ntrolleys\nChpater")
            return [[0, 3, 2, "A"], [5, 3, 1, None], [13, 7, 1, None], [4, 8, 3, None]]
        with patch.object(spell, "_errors", errors):
            self.assertEqual(spell._check(None,None,["𐐀a","trolleys","Chpater"]),
                             [{"index":0,"replacement":"A"},{"index":2,"replacement":None}])

    def test_decline_text_and_write_operations(self):
        for case in ("add","autocorrect","register","ignore","delete"):
            with self.assertRaises(ValueError):
                spell.process({"operation":case,"words":["Word"]})
        for words in ([""],[],["a"]*1025,["x"*81],["A\0B"],[None],["https://example.org"],
                      ["my business"],["C:\\x.pdf"],["aaa\nbbb"],"suggest"):
            with self.assertRaises(ValueError):
                spell.process({"operation":"check","language":"en-US","words":words})
        with self.assertRaises(ValueError):
            spell.process({"operation":"suggest","language":"en-US","words":["One","two"]})

    def test_dictionary_unavailable(self):
        with patch.object(spell,"_factory",side_effect=OSError()):
            self.assertEqual(spell.process({"operation":"languages"}),{"languages":[]})
            with self.assertRaises(ValueError):
                spell.process({"operation":"check","language":"en-US","words":["Chapter"]})

    def test_windows_spelling_service(self):
        available=spell.process({"operation":"languages"})["languages"]
        if "en-US" not in available:
            self.skipTest("No Windows en-US proofing tools installed")
        # A personal dictionary can affect suggestions. Test boundary and ordering
        # without making edits to any user or system dictionary.
        words=["Chapter","Chpater","Directory"]*90
        results=spell.process(dict(operation="check",language="en-US",words=words))["issues"]
        self.assertTrue(all(words[hit["index"]]=="Chpater" for hit in results))
        self.assertEqual(len(results),90 if results else 0)
        offers=spell.process(dict(operation="suggest",language="en-US",words=["Chpater"]))
        self.assertIsInstance(offers["suggestions"],list)
        self.assertLessEqual(len(offers["suggestions"]),8)


if __name__ == "__main__":
    unittest.main()
