"""Chapters of novels in which people have noted who says every line, to test Bookden on (eval-speakers.mjs): from the
Project Dialogism Novel Corpus by Krishnapriya Vishnubhotla, Adam Hammond and Graeme Hirst (CC BY 4.0), three chapters each
of the novels that the AI wasn't trained on. Nothing of it is kept here.
Usage: novels.py <out folder>"""
import ast
import csv
import http.client
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request

FROM = 'https://raw.githubusercontent.com/Priya22/project-dialogism-novel-corpus/master/data/'
NOVELS = ['APassageToIndia', 'HardTimes', 'MansfieldPark', 'OliverTwist', 'WhereAngelsFearToTread', 'WinnieThePooh']
PLACES = (0.12, 0.4, 0.7)  # how far into the novel
PAGE = 1900  # characters
HEADING = re.compile(r'(?m)^[ \t]*(?:(?:CHAPTER|Chapter)\b[^\n]{0,80}|(?:[IVXLC]+|\d+)\.?)[ \t]*$')


def get(novel, name):
    for wait in (5, 20, 60, None):  # (GitHub's file server is too busy at times)
        try:
            with urllib.request.urlopen(f'{FROM}{novel}/{name}', timeout=60) as r:
                return r.read().decode('utf-8')
        except (OSError, http.client.HTTPException) as e:
            passing = not isinstance(e, urllib.error.HTTPError) or e.code >= 500 or e.code in (408, 429)
            if wait is None or not passing:
                raise
            print(f'{novel}/{name}: {e}, again in {wait} s', file=sys.stderr)
            time.sleep(wait)


def printed(t, a, b):
    """The text a..b as a page shows it (curly quotation marks, no line ends), and where each character came from."""
    out, at, space = [], [], False
    for i in range(a, b):
        c = t[i]
        if c.isspace():
            space = bool(out)
            continue
        if c == '_':
            continue
        if space:
            out.append(' ')
            at.append(i - 1)
            space = False
        before = out[-1] if out else ' '
        after = t[i + 1] if i + 1 < len(t) else ' '
        if c == '"':
            c = '“' if before in ' ([—-–‘' and not (before in '—-–' and after.isspace()) else '”'
        elif c == "'":
            c = '‘' if before in ' ([—-–“' and after.isalpha() else '’'
        out.append(c)
        at.append(i)
    return ''.join(out), at


def paragraphs(t, a, b):
    out = []
    for m in re.finditer(r'(?:(?!\n[ \t]*\n).)+', t[a:b], re.S):
        s, at = printed(t, a + m.start(), a + m.end())
        if re.search(r'[A-Za-z]', s):
            out.append((s, at))
    return out


def chapter(novel, t, quotes, people, place):
    """A chapter near the place, of 9,000 characters at least (33,000 of it at most), with 30 lines or more."""
    said = [(a, b, q['speaker']) for q in quotes for a, b in ast.literal_eval(q['quoteByteSpans'])]
    heads = sorted(m.start() for m in HEADING.finditer(t))
    heads = [h for i, h in enumerate(heads) if i == 0 or h - heads[i - 1] > 2500]
    best = None
    for h, end in zip(heads, heads[1:] + [len(t)]):
        end = min(end, h + 33000)
        if end - h < 9000 or sum(h <= a < end for a, _, _ in said) < 30:
            continue
        far = abs((h + end) / 2 / len(t) - place)
        if best is None or far < best[0]:
            best = (far, h, end)
    _, h, end = best
    pages, page, size, pieces, lines = [], [], 0, [], []

    def add(k, o, s):
        nonlocal size
        pieces.append((k, o, o + len(s), sum(map(len, pages)) + len(page)))
        page.append(s)
        size += len(s)

    def turn():
        nonlocal page, size
        pages.append(page)
        page, size = [], 0

    paras = paragraphs(t, h, end)
    for k, (s, _) in enumerate(paras):
        o = 0
        while size + len(s) - o > PAGE:  # paragraphs are cut where the page ends
            cut = s.rfind(' ', o, o + max(0, PAGE - size))
            if cut > o:
                add(k, o, s[o:cut])
                o = cut + 1
            elif not page:
                add(k, o, s[o:o + PAGE])
                o = min(len(s), o + PAGE)
            turn()
        if o < len(s):
            add(k, o, s[o:])
    if page:
        turn()
    for k, (s, at) in enumerate(paras):
        for a, b, who in said:
            if b <= at[0] or a > at[-1]:
                continue
            here = [j for j, i in enumerate(at) if a <= i < b]
            if not here or who.startswith('_'):  # (nobody could tell, or a crowd)
                continue
            mid = min(here[-1], here[0] + 3)
            piece = next((p for p in pieces if p[0] == k and p[1] <= mid < p[2]), None)
            if piece:
                lines.append({'k': piece[3], 'at': mid - piece[1], 'text': s[here[0]:here[0] + 50], 'who': who})
    name = f'{novel} {round(place * 100)}%'
    return {'name': name, 'pages': pages, 'before': [s for s, _ in paragraphs(t, max(0, h - 70000), h)], 'people': people, 'lines': lines}


out = sys.argv[1]
os.makedirs(out, exist_ok=True)
for novel in NOVELS:
    text = get(novel, 'novel_text.txt')
    quotes = list(csv.DictReader(io.StringIO(get(novel, 'quotation_info.csv'))))
    people = {}
    for c in csv.DictReader(io.StringIO(get(novel, 'character_info.csv'))):
        aliases = set(ast.literal_eval(c['Aliases'])) if c['Aliases'].strip() else set()
        people[c['Main Name']] = {'aliases': sorted(aliases | {c['Main Name']}), 'g': c['Gender']}
    for place in PLACES:
        c = chapter(novel, text, quotes, people, place)
        with open(os.path.join(out, f'{novel}-{round(place * 100)}.json'), 'w') as f:
            json.dump(c, f, ensure_ascii=False)
        print(c['name'], len(c['pages']), 'pages,', len(c['lines']), 'lines')
