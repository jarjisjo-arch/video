"""Build samples/reading-with-folio.pdf, the guide offered on an empty shelf.

Usage:  pip install reportlab && python3 tools/make_sample.py
"""
import os

from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A5
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import PageBreak, Paragraph, SimpleDocTemplate, Spacer

OUT = os.path.join(os.path.dirname(__file__), '..', 'samples', 'reading-with-folio.pdf')
INK = HexColor('#151B2C')
BLUE = HexColor('#2E49C2')
GREY = HexColor('#5B6478')

body = ParagraphStyle('Body', fontName='Times-Roman', fontSize=11.5, leading=16.5, textColor=INK, spaceAfter=7)
lead = ParagraphStyle('Lead', parent=body, fontName='Times-Italic', fontSize=13, leading=19, spaceAfter=12)
h1 = ParagraphStyle('Chapter', fontName='Times-Bold', fontSize=22, leading=27, textColor=INK, spaceAfter=4)
kicker = ParagraphStyle('Kicker', fontName='Helvetica-Bold', fontSize=8, leading=10, textColor=BLUE, spaceAfter=6)
tip = ParagraphStyle('Tip', parent=body, fontName='Helvetica', fontSize=9.5, leading=13.5, textColor=GREY,
                     leftIndent=10, borderPadding=(6, 8, 6, 8), spaceBefore=6, spaceAfter=10,
                     backColor=HexColor('#EEF0F4'))
bullet = ParagraphStyle('Bullet', parent=body, leftIndent=14, bulletIndent=2, spaceAfter=4)

CHAPTERS = [
    ('Your library', [
        ('lead', 'Every PDF you add becomes a book on your shelf, with a cover, a progress bar and a place in your reading life.'),
        ('p', 'Tap <b>Add PDF</b> to choose one or more files. On a computer you can also drag PDFs onto the library. Bookden reads each file’s title and author, makes a cover from its first page, and skips a book that is already on your shelf.'),
        ('p', 'The book you are reading appears at the top under <b>Continue reading</b>, showing the page you are on and roughly how long the rest will take. Open it and Bookden returns you to the exact spot where you stopped, even on a different device when your library is synced.'),
        ('b', 'Filter by Reading, Not started, Finished or Favorites, or by your own shelves.'),
        ('b', 'Sort by recently read, recently added, title, author or progress.'),
        ('b', 'Switch between covers and a compact list from the sort menu.'),
        ('tip', 'Press and hold a book (or use its ⋯ button) for quick actions: details, cover, shelves, favorite, finished, delete.'),
    ]),
    ('Turning pages', [
        ('lead', 'Read the way that suits the book and the screen in your hand.'),
        ('p', 'Open the <b>Aa</b> panel to choose a layout. <b>Scroll</b> flows pages downward like a web page. <b>Pages</b> shows one page at a time; swipe sideways or tap the left and right edges to turn. <b>Swipe</b> lines the pages up side by side. Turn on <b>two pages side by side</b> for an open-book spread on a tablet or computer.'),
        ('p', 'Pinch to zoom on a phone, or hold Ctrl and scroll on a computer. The slider at the bottom jumps anywhere in the book and shows the chapter as you drag; tap the page number to type one in.'),
        ('p', 'The contents button lists the book’s chapters, a grid of page thumbnails, your bookmarks and your highlights.'),
        ('tip', 'Keyboard: arrow keys turn pages, B bookmarks, T opens contents, / searches, + and − zoom (or change the text size in flowing text), F goes full screen, Esc goes back.'),
    ]),
    ('Comfortable reading', [
        ('lead', 'Small screens, late nights and long chapters each call for something different.'),
        ('p', 'Pick a page color: <b>Paper</b>, warm <b>Sepia</b>, soft <b>Dusk</b>, or true-black <b>Night</b> for dark rooms. Brightness dims the page without touching your phone’s settings, and Warmth adds an amber night-light tint.'),
        ('p', '<b>Flowing text</b> lifts the words out of the PDF and lays them out as one continuous column that you simply scroll, so a page designed for paper becomes easy to read on a phone. Tap the lines button at the top of the screen to switch it on or off.'),
        ('p', 'Make the words as large or as small as you like with <b>A−</b> and <b>A+</b> at the bottom, the slider in the <b>Aa</b> panel, or by pinching the text. Your place stays put while the size changes. Small numbers in the text show where each original page begins, and highlights, notes, search and Read aloud all work as usual. The <b>Aa</b> panel also sets the typeface, line spacing, margins and alignment, and can open every book in flowing text.'),
        ('p', '<b>Auto-scroll</b> moves the text at a steady pace you set; touch the page to pause. Bookden can also keep the screen awake while a book is open.'),
    ]),
    ('Highlights, notes and bookmarks', [
        ('lead', 'Mark what matters and find it again later.'),
        ('p', 'Select any text to bring up the toolbar. Pick one of five colors to highlight it, or tap <b>Note</b> to write your thoughts beside it. Tap a highlight later to change its color, edit the note, copy it or delete it.'),
        ('p', 'Tap the ribbon at the top to bookmark the page. Everything you mark is gathered in the <b>Notebook</b>, grouped by book, searchable, and filterable by color. Export a single book or your whole notebook as a Markdown file.'),
        ('p', 'Use <b>Look up</b> on a word for a definition and quick links to the web, Wikipedia or a translator, and <b>Find</b> to search the whole book for a phrase.'),
        ('tip', 'Try it now: select this sentence and give it a yellow highlight, then open the Notebook.'),
    ]),
    ('Listening', [
        ('lead', 'Let Bookden read to you while you cook, walk or rest your eyes.'),
        ('p', 'Choose <b>Read aloud</b> from the ⋯ menu, or select a passage and tap <b>Read</b>. Bookden reads sentence by sentence and turns the pages for you. In flowing text, the sentence being read is highlighted as it goes.'),
        ('p', 'Change the voice and the speed, skip back or forward a sentence, and set a sleep timer for 10 to 60 minutes or for the end of the chapter.'),
    ]),
    ('Covers and shelves', [
        ('lead', 'Make the shelf look like yours.'),
        ('p', 'Open a book’s details and tap its cover. <b>Design</b> builds a typeset cover in one of five styles and twelve book-cloth colors. <b>Photo</b> uses any picture, which you can move and zoom to fit. <b>A page</b> uses any page of the book itself.'),
        ('p', 'Shelves group books however you like: a course, a genre, a reading list for next summer. A book can sit on several shelves. Details also hold a star rating, tags, a favorite mark and your own notes about the book.'),
    ]),
    ('Goals and stats', [
        ('lead', 'A little structure helps a reading habit grow.'),
        ('p', 'Bookden counts time only while a book is open and you are actually reading, and counts a page once you have spent a few seconds on it. <b>Stats</b> shows today against your daily goal, how many days in a row you have read, and how many books you have finished toward this year’s goal.'),
        ('p', 'The reading calendar shades each day by how long you read. Charts show minutes per day for the last week or month, or time per month for the year, along with the books you spent the most time with.'),
    ]),
    ('Keeping your books safe', [
        ('lead', 'Your books are yours. Bookden keeps them private.'),
        ('p', 'When Bookden runs on its own website, your books are stored in your browser on this device and never uploaded. Install it to your home screen from the browser menu so it opens full screen, works offline and keeps your books safe from automatic cleanup.'),
        ('p', 'In the Android app, your books are saved privately on your phone. Turn on <b>Google Drive backup</b> in <b>Settings</b> to keep a copy in your own Google Drive and get your whole library back on a new phone.'),
        ('p', 'In <b>Settings</b>, <b>Back up everything</b> saves one .zip file with all your PDFs, covers, highlights, notes, shelves and reading time. <b>Restore a backup</b> adds it to any copy of Bookden.'),
        ('tip', 'Search this book for the word marginalia to see search results with their surrounding text.'),
        ('p', 'In the margins of old books, readers left marginalia: notes, arguments and small drawings addressed to the page. Bookden’s notebook is a tidier place for the same habit. Happy reading.'),
    ]),
]


class GuideDoc(SimpleDocTemplate):
    def afterFlowable(self, flowable):
        if isinstance(flowable, Paragraph) and flowable.style.name == 'Chapter':
            key = 'c%d' % self.chapter_n
            self.chapter_n += 1
            self.canv.bookmarkPage(key)
            self.canv.addOutlineEntry(flowable.getPlainText(), key, level=0)


def cover(canvas, doc):
    w, h = A5
    canvas.saveState()
    canvas.setFillColor(HexColor('#1F3196'))
    canvas.rect(0, 0, w, h, stroke=0, fill=1)
    canvas.setFillColor(HexColor('#FFE45C'))
    canvas.rect(w - 32 * mm, h - 70 * mm, 12 * mm, 70 * mm, stroke=0, fill=1)
    p = canvas.beginPath()
    p.moveTo(w - 32 * mm, h - 70 * mm)
    p.lineTo(w - 26 * mm, h - 64 * mm)
    p.lineTo(w - 20 * mm, h - 70 * mm)
    p.close()
    canvas.setFillColor(HexColor('#1F3196'))
    canvas.drawPath(p, stroke=0, fill=1)
    canvas.setFillColor(HexColor('#F7F7F4'))
    canvas.setFont('Times-Bold', 30)
    canvas.drawString(18 * mm, h - 110 * mm, 'Reading')
    canvas.drawString(18 * mm, h - 122 * mm, 'with Bookden')
    canvas.setFont('Times-Italic', 13)
    canvas.drawString(18 * mm, h - 136 * mm, 'A short guide to your reading app')
    canvas.setFont('Helvetica', 8.5)
    canvas.setFillColor(HexColor('#C9D1F5'))
    canvas.drawString(18 * mm, 16 * mm, 'Eight chapters · about ten minutes')
    canvas.restoreState()


def later(canvas, doc):
    canvas.saveState()
    canvas.setFont('Helvetica', 8)
    canvas.setFillColor(GREY)
    canvas.drawCentredString(A5[0] / 2, 10 * mm, str(doc.page))
    canvas.restoreState()


def build():
    doc = GuideDoc(OUT, pagesize=A5, title='Reading with Bookden', author='Bookden', subject='A short guide to the Bookden reading app',
                   leftMargin=17 * mm, rightMargin=17 * mm, topMargin=18 * mm, bottomMargin=20 * mm)
    doc.chapter_n = 0
    story = [PageBreak()]
    for i, (title, parts) in enumerate(CHAPTERS, 1):
        story.append(Paragraph(f'CHAPTER {i}', kicker))
        story.append(Paragraph(title, h1))
        story.append(Spacer(1, 4 * mm))
        for kind, text in parts:
            if kind == 'lead':
                story.append(Paragraph(text, lead))
            elif kind == 'b':
                story.append(Paragraph(text, bullet, bulletText='•'))
            elif kind == 'tip':
                story.append(Paragraph(text, tip))
            else:
                story.append(Paragraph(text, body))
        if i < len(CHAPTERS):
            story.append(PageBreak())
    doc.build(story, onFirstPage=cover, onLaterPages=later)
    print(OUT, os.path.getsize(OUT), 'bytes')


if __name__ == '__main__':
    build()
