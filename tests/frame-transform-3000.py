"""Frame placement must survive physical export, text readback and a second edit."""
import base64
import math
import os
import sys
import tempfile
import unittest
from unittest.mock import patch
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/"native"), str(ROOT/"tests")]
import fitz
from frame_transform import matrix, read_parameters, spacing_hint
from p8_helpers import models, save, pixels
from story import layout


def base():
    with fitz.open() as doc:
        page = doc.new_page(width=496, height=510)
        page.insert_text((80, 45), "CHECK ORIGINAL", fontsize=11)
        return doc.tobytes()


def model(text, angle=32.5, sx=1.35, sy=.75, skew=11, rtl=False):
    return dict(text=text, pageWidth=496, pageHeight=510, size=16, lineHeight=1.35,
                align="right" if rtl else "left", direction="rtl" if rtl else "ltr",
                writingMode="horizontal-tb", directionSupported=True,
                layoutMode="reflow", color="#183B4B", frame=dict(x=151, y=224, width=192, height=42),
                frameTransform=dict(angle=angle, skew=skew, scaleX=sx, scaleY=sy), editedFrame=True)


def origins(data):
    with fitz.open(stream=data, filetype="pdf") as doc:
        return [origin for span in doc[0].get_texttrace()
                for cp, gid, origin, _ in span["chars"] if gid > 0 and not chr(cp).isspace()]


class FrameTransform(unittest.TestCase):
    def test_spacing_is_numeric_bounded_and_requires_a_matching_utf16_length(self):
        valid=[1,5,0,9.5,16,100,-1,3,5.5,-20.4]
        self.assertEqual(spacing_hint(valid,"a💡bc"),valid)
        self.assertIsNone(spacing_hint(valid,"abcd"))
        for bad in ([],valid+[0],valid+[1,2,3],valid+[5,0,0],valid+[3,1,1]*300):
            self.assertIsNone(spacing_hint(bad,"a💡bc"))
        for i,v in ((0,True),(2,2.1),(3,-7),(4,0),(5,float("inf")),(6,0),
                    (7,-2),(7,2),(8,28801),(9,"test")):
            self.assertIsNone(spacing_hint([*valid[:i],v,*valid[i+1:]],"a💡bc"))

    def test_generated_word_break_and_double_hyphen_recover_real_positions(self):
        from fast_layout import font_data
        key = font_data("builtin-latin")["key"]
        for text in ("One item","R --test"," Note 07","  File"):
            m=model(text,angle=0,sx=.93,sy=1.04,skew=0)
            glyphs=[]
            for i,ch in enumerate(text):
                wrap = text.startswith("One") and i>=4
                x = 151+(i-4 if wrap else i)*10+(40 if text.startswith(" ") and i else 0)
                y = 238+21.6*wrap
                glyphs.append(dict(text=ch,start=i,end=i+1,fontKey=key,size=16,
                                   x=x,y=y-12,originX=x,baseline=y,w=9,h=14))
            fast = dict(version=1,text=text,glyphs=glyphs)
            if text.startswith("One"):
                fast["wrap"]=[4,5.25]
                fast["spacing"]=[1,8,1,9.3,16,100,-1,4,35.2,-21.6]
            m.update(layoutMode="preserve",fontKey=key,allowOverflow=True,fastLayout=fast)
            _,entries=models(save(base(),m))
            item=next(c for c in entries if c["text"]==text)
            original=item["originalLayout"]
            self.assertEqual(original.get("wrap"),fast.get("wrap"))
            self.assertEqual(original.get("spacing"),fast.get("spacing"))
            for expected,actual in zip(glyphs,original["glyphs"],strict=True):
                self.assertAlmostEqual(actual["originX"],expected["originX"],delta=.002)
                self.assertAlmostEqual(actual["baseline"],expected["baseline"],delta=.002)

    def test_single_cid_ligature_keeps_shared_position_after_repeat_edit(self):
        from fast_layout import font_data
        from content import saved_ligature
        from pypdf.generic import DictionaryObject, NameObject as N
        key=font_data("builtin-latin")["key"]
        m=model("fit 2026",angle=0,sx=.93,sy=1.04,skew=0)
        glyphs=[]
        for i,ch in enumerate(m["text"]):
            x=152+max(0,i-1)*11
            glyphs.append(dict(text=ch,start=i,end=i+1,fontKey=key,size=16,
                               x=x,y=226,originX=x,baseline=240,w=9,h=14))
        fast=dict(version=1,text=m["text"],glyphs=glyphs)
        m.update(layoutMode="preserve",fontKey=key,allowOverflow=True,fastLayout=fast)
        raw=save(base(),m)
        _,entries=models(raw)
        item=next(c for c in entries if c["text"]==m["text"])
        anchors=item["originalLayout"]["glyphs"]
        self.assertEqual(anchors[0]["originX"],anchors[1]["originX"])
        self.assertGreater(anchors[2]["originX"],anchors[1]["originX"]+10)
        page={"/Resources":{"/Font":{"/F":DictionaryObject({N("/Subtype"):N("/Type0"),
                                                            N("/Encoding"):N("/Identity-H")})}}}
        entry={"flowGroup":1,"at":4,"actualText":"fi","semanticScopes":[{"count":1}]}
        self.assertTrue(saved_ligature(page,entry,"fi",{4:("/F",b"\x00\x19")}))
        self.assertFalse(saved_ligature(page,entry,"fi",{4:("/F",b"\x00\x19\x00\x20")}))
        self.assertFalse(saved_ligature(page,entry,"ft",{4:("/F",b"\x00\x19")}))

    def test_own_subset_reuses_cached_face_with_no_document_reference(self):
        from fast_layout import font_data
        key = font_data("builtin-latin")["key"]
        m = model("Fill")
        glyphs = [dict(text=ch,start=i,end=i+1,fontKey=key,size=16,
                       x=160+i*11,y=230,originX=160+i*11,baseline=244,w=10,h=14)
                  for i,ch in enumerate(m["text"])]
        m.update(layoutMode="preserve",fontKey=key,allowOverflow=True,
                 fastLayout=dict(version=1,text=m["text"],glyphs=glyphs))
        with tempfile.TemporaryDirectory() as tmp, patch.dict(os.environ,{"FOLIO_FONT_MATCH_CACHE":tmp}):
            data = save(base(),m)
            self.assertNotIn(key.encode(),data)
            self.assertNotIn(tmp.encode(),data)
            def reopened():
                _, entries = models(data)
                return next(c for c in entries if c["text"]=="Fill")
            self.assertEqual(reopened()["fontKey"],key)
            # Losing the optional local cache must not affect a recipient.
            for f in Path(tmp).glob("own-subset-*.cache"):
                f.write_bytes(b"."*32)
            recovered = reopened()
            self.assertEqual(recovered["frameTransform"],m["frameTransform"])
            self.assertTrue(recovered.get("fontKey"))
            self.assertNotEqual(recovered["fontKey"],key)

    def test_export_affine_matrix_and_recover_across_three_generations(self):
        blank = base()
        untouched = pixels(blank, clip=(0, 0, 496, 60))
        for text, change, options in (
            ("Station 07", "Station 09", {}),
            ("A车站-08", "A车站-09", dict(angle=-103)),
            ("الطقس 2026", "الطقس 2027", dict(rtl=True)),
            ("中文 排版", "中文 阅读", dict(angle=90, skew=0)),
            ("Station 07", "Station 09", dict(angle=180, skew=0)),
        ):
            with self.subTest(text=text, options=options):
                m = model(text, **options)
                result = layout(m)
                physical = base64.b64decode(result["fragment"])
                flat = dict(m)
                del flat["frameTransform"]
                local = base64.b64decode(layout(flat)["fragment"])
                pts = origins(local)
                transformed = origins(physical)
                self.assertTrue(pts)
                self.assertEqual(len(pts), len(transformed))
                a,b,c,d,e,f = matrix(m)
                for (x,y),(u,v) in zip(pts,transformed):
                    self.assertAlmostEqual(a*x+c*(510-y)+e,u,delta=.002)
                    self.assertAlmostEqual(510-(b*x+d*(510-y)+f),v,delta=.002)
                data = save(blank, m, result=result)
                proof = pixels(data)
                for expected, new in [(text,change),(change,text),(text,None)]:
                    self.assertEqual(pixels(data, clip=(0, 0, 496, 60)), untouched)
                    _, blocks = models(data)
                    placed = [b for b in blocks if b.get("editedFrame")]
                    self.assertEqual(len(placed), 1, [b["text"] for b in blocks])
                    item = placed[0]
                    self.assertEqual(item["text"], expected)
                    self.assertEqual(item["frame"],m["frame"])
                    self.assertEqual(item["frameTransform"],m["frameTransform"])
                    self.assertAlmostEqual(item["size"],16,delta=.001)
                    if new:
                        item.update(text=new,allowOverflow=True)
                        data = save(data, item)
                self.assertEqual(sum(a != b for a,b in zip(proof,pixels(data))), 0)

    def test_invalid_measurements_cannot_reach_the_writer(self):
        from pypdf.generic import ArrayObject, FloatObject
        good = ArrayObject([FloatObject(v) for v in [1,1,32,0,0,0]])
        self.assertEqual(read_parameters(good)["angle"],32)
        self.assertIsNone(read_parameters(ArrayObject(good[:-1])))
        self.assertIsNone(read_parameters(ArrayObject([FloatObject(0),*good[1:]])))
        for field, v in [("scaleX",0),("scaleY",-1),("scaleX",1000),
                         ("angle",math.nan),("angle",True),("skew",88)]:
            p=model("Frame")
            p["frameTransform"][field]=v
            with self.assertRaises(ValueError):
                layout(p)


if __name__ == "__main__":
    unittest.main()
