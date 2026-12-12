// Notes and highlights as Markdown.

import { fmtDate, sanitizeFilename, plural } from './util.js';
import { saveBlob } from './platform.js';
import { toast } from './ui/overlay.js';
import { t } from './i18n.js';

// The notes file is written in Bookden's language.
const COLOR_NAMES = { yellow: 'Yellow highlight', green: 'Green highlight', blue: 'Blue highlight', pink: 'Pink highlight', purple: 'Purple highlight' };

export function notesMarkdown(book, notes) {
  const highlights = notes.filter((n) => n.kind === 'highlight').sort((a, b) => a.page - b.page || (a.rects?.[0]?.[2] ?? 0) - (b.rects?.[0]?.[2] ?? 0));
  const bookmarks = notes.filter((n) => n.kind === 'bookmark').sort((a, b) => a.page - b.page);
  const lines = [`# ${book.title}`];
  if (book.author) lines.push(`*${book.author}*`);
  lines.push('', `${t('Exported from Bookden on {date}', { date: fmtDate(Date.now()) })} · ${plural(highlights.length, 'highlight')} · ${plural(bookmarks.length, 'bookmark')}`);
  let chapter = null;
  for (const h of highlights) {
    if (h.chapter && h.chapter !== chapter) { chapter = h.chapter; lines.push('', `## ${chapter}`); }
    lines.push('', ...h.text.split('\n').map((l) => `> ${l}`));
    lines.push('', `— ${t('Page {page}', { page: h.page })} · ${t(COLOR_NAMES[h.color] || COLOR_NAMES.yellow)} · ${fmtDate(h.createdAt)}`);
    if (h.note) lines.push('', `**${t('Note:')}** ${h.note}`);
  }
  if (bookmarks.length) {
    lines.push('', `## ${t('Bookmarks')}`, '');
    for (const b of bookmarks) lines.push(`- ${t('Page {page}', { page: b.page })}${b.label ? ` — ${b.label}` : ''}`);
  }
  return lines.join('\n') + '\n';
}

export async function exportNotes(book, notes) {
  if (!notes.some((n) => n.kind === 'highlight' || n.kind === 'bookmark')) {
    toast(t('There are no highlights or bookmarks in this book yet.'));
    return;
  }
  const md = notesMarkdown(book, notes);
  try {
    const ok = await saveBlob(new Blob([md], { type: 'text/markdown' }), `${t('{title} – notes', { title: sanitizeFilename(book.title) })}.md`);
    if (ok) toast(t('Notes exported'), { kind: 'ok' });
  } catch (e) {
    toast(e.message, { kind: 'error' });
  }
}
