"""Read text and its declared styles without drawing a page or decompressing images."""
import math
import re

import fitz

from inspection_source import layout_page


def heading_runs(page):
    # Coordinates are in PDF user space. The renderer applies the view rotation
    # and /UserUnit once, as it does for the regular PDF.js text path.
    to_pdf = ~page.transformation_matrix
    flags = fitz.TEXTFLAGS_DICT & ~(fitz.TEXT_PRESERVE_IMAGES | fitz.TEXT_PRESERVE_LIGATURES)
    for block in page.get_text("dict", flags=flags)["blocks"]:
        for line in block.get("lines", ()):
            dx, dy = line["dir"]
            for span in line["spans"]:
                text = span["text"]
                if not text.strip():
                    continue
                size = span["size"]
                x, y = fitz.Point(span["origin"]) * to_pdf
                if dy == 0:
                    # RTL spans can start at the rightmost glyph even when
                    # MuPDF reports a positive writing vector.
                    edge = span["bbox"][0 if dx > 0 else 2]
                    x = (fitz.Point(edge, span["origin"][1]) * to_pdf).x
                    length = span["bbox"][2] - span["bbox"][0]
                elif dx == 0 and line["wmode"]:
                    rect = fitz.Rect(span["bbox"]) * to_pdf
                    x = rect.x0 if dy > 0 else rect.x1
                    y = rect.y1 if dy > 0 else rect.y0
                    length = rect.height
                else:
                    # The axis-aligned bounding box includes the ascender and
                    # descender. Projecting its width alone misplaces 90° text.
                    quad = fitz.recover_quad((dx, dy), span)
                    length = abs(quad.ur - quad.ul)
                if size <= 0 or not all(math.isfinite(v) for v in (x, y, size, dx, dy, length)):
                    continue
                font = re.sub(r"^[A-Z]{6}\+", "", span["font"])
                yield dict(str=text.rstrip("\r\n"), font=font, color=f"#{span['color'] & 0xFFFFFF:06x}",
                           vertical=bool(line["wmode"]),
                           bold=bool(span["flags"] & fitz.TEXT_FONT_BOLD),
                           italic=bool(span["flags"] & fitz.TEXT_FONT_ITALIC),
                           width=length, height=size,
                           transform=[dx * size, -dy * size, dy * size, dx * size, x, y])


def collect(args):
    pages = args["pages"]
    if not isinstance(pages, list) or len(pages) > 16:
        raise ValueError("标题样式请求的页数无效")
    with fitz.open(args["input"], filetype="pdf") as doc:
        if any(type(i) is not int or not 1 <= i <= len(doc) for i in pages):
            raise ValueError("页码超出范围")
        return {"pages": {str(i): list(heading_runs(layout_page(doc, i))) for i in dict.fromkeys(pages)}}
