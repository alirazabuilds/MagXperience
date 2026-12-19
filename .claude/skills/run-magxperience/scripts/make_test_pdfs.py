"""Make the two synthetic test PDFs used by the run/verify journeys.

  test-magazine.pdf  24 pages, magazine trim (8.25 x 10.75 in): cover, three-column
                     articles with headings, a photo that crosses the gutter on 2-3,
                     a figure with a caption, PDF bookmarks for the contents list.
  test-book.pdf      172 pages, 6 x 9 in, one column, 12 chapters with bookmarks.
                     Over 160 pages, so the library files it on the Books shelf.

All text is original and generated here, so the files are safe to keep next to a public
repo (they are still gitignored). Usage: python3 make_test_pdfs.py <out-dir>
"""
import math
import os
import random
import sys

from reportlab.lib.colors import Color, HexColor, white
from reportlab.lib.units import inch
from reportlab.pdfgen import canvas

random.seed(7)

SUBJ = ["The old press", "A careful reader", "Every quiet library", "The night editor", "A sheet of paper",
        "The binder", "Our photographer", "The mapmaker", "A small bookshop", "The printer's apprentice"]
VERB = ["remembers", "measures", "collects", "folds", "describes", "keeps", "follows", "repairs", "notices", "explains"]
OBJ = ["the smell of fresh ink", "a column of tidy type", "the weight of a finished issue", "the edge of every page",
       "the light across the desk", "a story worth telling twice", "the margins where notes gather",
       "the rhythm of a long article", "the colour of morning paper", "a map of the harbour"]
TAIL = ["before the city wakes", "with patient hands", "one line at a time", "while the kettle cools",
        "as the rain eases off", "long after closing time", "without hurrying", "in the corner by the window"]


def sentence():
    s = f"{random.choice(SUBJ)} {random.choice(VERB)} {random.choice(OBJ)} {random.choice(TAIL)}."
    return s


def paragraph(n=None):
    return " ".join(sentence() for _ in range(n or random.randint(3, 6)))


def wrap(c, text, font, size, width):
    words, lines, cur = text.split(), [], ""
    for w in words:
        t = (cur + " " + w).strip()
        if c.stringWidth(t, font, size) <= width:
            cur = t
        else:
            lines.append(cur)
            cur = w
    if cur:
        lines.append(cur)
    return lines


def flow_columns(c, paras, x0, y_top, y_bot, ncol, colw, gap, font="Times-Roman", size=9.5, lead=12.5):
    """Lay paragraphs into columns; returns the paragraphs that did not fit."""
    col, y = 0, y_top
    paras = list(paras)
    while paras:
        lines = wrap(c, paras[0], font, size, colw)
        for i, ln in enumerate(lines):
            if y < y_bot:
                col += 1
                y = y_top
                if col >= ncol:
                    paras[0] = " ".join(lines[i:])
                    return paras
            c.setFont(font, size)
            c.drawString(x0 + col * (colw + gap), y, ln)
            y -= lead
        y -= lead * 0.6
        paras.pop(0)
    return []


def photo(c, x, y, w, h, hue):
    """A soft synthetic 'photo': gradient sky, hills, a sun. Drawn as vector art."""
    steps = 40
    for i in range(steps):
        t = i / steps
        c.setFillColor(Color(0.35 + 0.5 * t, 0.55 + 0.3 * t * hue, 0.85 - 0.2 * t))
        c.rect(x, y + h * t, w, h / steps + 1, stroke=0, fill=1)
    c.setFillColor(HexColor("#f7d26a"))
    c.circle(x + w * 0.72, y + h * 0.7, h * 0.09, stroke=0, fill=1)
    for k, col in enumerate(["#3f6b4a", "#2f5239", "#21402b"]):
        c.setFillColor(HexColor(col))
        p = c.beginPath()
        p.moveTo(x, y)
        for j in range(0, 41):
            px = x + w * j / 40
            py = y + h * (0.25 + 0.12 * k * -1 + 0.08 * math.sin(j / 3 + k * 2))
            p.lineTo(px, py)
        p.lineTo(x + w, y)
        p.close()
        c.drawPath(p, stroke=0, fill=1)


def magazine(path):
    W, H = 8.25 * inch, 10.75 * inch
    c = canvas.Canvas(path, pagesize=(W, H))
    c.setTitle("Test Magazine — Winter Issue")
    c.setAuthor("MagXperience test suite")
    margin, gap, ncol = 0.6 * inch, 0.22 * inch, 3
    colw = (W - 2 * margin - (ncol - 1) * gap) / ncol
    outline = []

    # 1 cover
    photo(c, 0, 0, W, H, 0.8)
    c.setFillColor(white)
    c.setFont("Helvetica-Bold", 58)
    c.drawString(margin, H - 1.5 * inch, "PAPERWORKS")
    c.setFont("Helvetica", 16)
    c.drawString(margin, H - 1.9 * inch, "Test Magazine  ·  Winter Issue")
    c.setFont("Helvetica-Bold", 22)
    c.drawString(margin, 1.6 * inch, "The Art of the Page")
    c.setFont("Helvetica", 13)
    c.drawString(margin, 1.25 * inch, "Inks, folds and the long life of print")
    outline.append(("Cover", 0))
    c.showPage()

    # 2-3 opening spread: one photo across the gutter (left half on 2, right half on 3)
    for half in (0, 1):
        c.saveState()
        c.translate(-W * half, 0)
        photo(c, 0, H * 0.42, 2 * W, H * 0.58, 0.4)
        c.restoreState()
        c.setFillColor(HexColor("#111111"))
        if half == 0:
            c.setFont("Helvetica-Bold", 30)
            c.drawString(margin, H * 0.42 - 0.6 * inch, "The Art of the Page")
            c.setFont("Helvetica-Oblique", 12)
            c.drawString(margin, H * 0.42 - 0.9 * inch, "By Test Writer")
            flow_columns(c, [paragraph(5) for _ in range(3)], margin, H * 0.42 - 1.25 * inch, margin, ncol, colw, gap)
        else:
            flow_columns(c, [paragraph(5) for _ in range(4)], margin, H * 0.42 - 0.4 * inch, margin, ncol, colw, gap)
        c.setFont("Helvetica", 8)
        c.drawCentredString(W / 2, 0.35 * inch, str(2 + half))
        c.showPage()
    outline.append(("The Art of the Page", 1))

    # 4..23 articles: heading, three columns, a figure with a caption every few pages
    titles = ["Inks of the World", "How a Fold Works", "The Night Shift", "Maps and Margins", "Paper Weather"]
    page = 4
    for t in titles:
        outline.append((t, page - 1))
        paras = [paragraph() for _ in range(26)]
        first = True
        while page <= 23 and paras:
            c.setFillColor(HexColor("#111111"))
            top = H - margin
            if first:
                c.setFont("Helvetica-Bold", 26)
                c.drawString(margin, top - 20, t)
                c.setFont("Helvetica-Oblique", 11)
                c.drawString(margin, top - 40, f"By Test Writer {page}")
                top -= 70
                first = False
            if page % 3 == 0:
                fh = 2.2 * inch
                photo(c, margin, top - fh, colw * 2 + gap, fh, 0.6)
                c.setFont("Helvetica-Oblique", 8.5)
                c.drawString(margin, top - fh - 12, f"Figure {page}: a quiet valley at first light, used here as a test picture.")
                c.setFillColor(HexColor("#111111"))
                paras = flow_columns(c, paras, margin + 2 * (colw + gap), top, margin + 0.3 * inch, 1, colw, gap) if paras else []
                paras = flow_columns(c, paras, margin, top - fh - 30, margin + 0.3 * inch, 2, colw, gap) if paras else []
            else:
                paras = flow_columns(c, paras, margin, top, margin + 0.3 * inch, ncol, colw, gap)
            c.setFont("Helvetica", 8)
            c.drawCentredString(W / 2, 0.35 * inch, str(page))
            c.showPage()
            page += 1
            if len(paras) > 0 and page % 4 == 0:
                break
    while page <= 23:
        c.setFont("Times-Roman", 10)
        flow_columns(c, [paragraph() for _ in range(12)], margin, H - margin, margin + 0.3 * inch, ncol, colw, gap)
        c.setFont("Helvetica", 8)
        c.drawCentredString(W / 2, 0.35 * inch, str(page))
        c.showPage()
        page += 1

    # 24 back cover
    c.setFillColor(HexColor("#20324a"))
    c.rect(0, 0, W, H, stroke=0, fill=1)
    c.setFillColor(white)
    c.setFont("Helvetica-Bold", 24)
    c.drawCentredString(W / 2, H / 2, "See you next issue")
    c.showPage()
    c.save()
    _add_outline(path, outline)


def book(path):
    W, H = 6 * inch, 9 * inch
    c = canvas.Canvas(path, pagesize=(W, H))
    c.setTitle("A Test Book of Quiet Rooms")
    c.setAuthor("MagXperience test suite")
    m = 0.75 * inch
    outline = []
    c.setFont("Times-Bold", 26)
    c.drawCentredString(W / 2, H * 0.62, "A Test Book")
    c.drawCentredString(W / 2, H * 0.62 - 32, "of Quiet Rooms")
    c.setFont("Times-Italic", 13)
    c.drawCentredString(W / 2, H * 0.62 - 70, "MagXperience test suite")
    c.showPage()
    outline.append(("Title page", 0))
    page = 2
    for ch in range(1, 13):
        outline.append((f"Chapter {ch}", page - 1))
        paras = [paragraph() for _ in range(100)]
        first = True
        while paras:
            top = H - m
            if first:
                c.setFont("Times-Bold", 20)
                c.drawString(m, top - 40, f"Chapter {ch}")
                top -= 80
                first = False
            paras = flow_columns(c, paras, m, top, m, 1, W - 2 * m, 0, size=10.5, lead=14)
            c.setFont("Times-Roman", 8)
            c.drawCentredString(W / 2, 0.4 * inch, str(page))
            c.showPage()
            page += 1
    while page <= 172:
        c.showPage()
        page += 1
    c.save()
    _add_outline(path, outline)


def _add_outline(path, items):
    """Add PDF bookmarks (the library builds its contents list from these)."""
    try:
        from pypdf import PdfReader, PdfWriter
    except ImportError:  # bookmarks are nice to have; the reader falls back to headings
        return
    r = PdfReader(path)
    w = PdfWriter()
    w.append(r)
    for title, idx in items:
        w.add_outline_item(title, idx)
    with open(path, "wb") as f:
        w.write(f)


if __name__ == "__main__":
    out = sys.argv[1] if len(sys.argv) > 1 else "."
    os.makedirs(out, exist_ok=True)
    magazine(os.path.join(out, "test-magazine.pdf"))
    book(os.path.join(out, "test-book.pdf"))
    print("wrote", out)
