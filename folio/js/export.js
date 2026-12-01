// Notes and highlights as Markdown.

import { fmtDate, sanitizeFilename } from './util.js';
import { saveBlob } from './platform.js';
import { toast } from './ui/overlay.js';

const COLOR_NAMES = { yellow: 'Yellow', green: 'Green', blue: 'Blue', pink: 'Pink', purple: 'Purple' };

export function notesMarkdown(book, notes) {
  const highlights = notes.filter((n) => n.kind === 'highlight').sort((a, b) => a.page - b.page || (a.rects?.[0]?.[2] ?? 0) - (b.rects?.[0]?.[2] ?? 0));
  const bookmarks = notes.filter((n) => n.kind === 'bookmark').sort((a, b) => a.page - b.page);
  const lines = [`# ${book.title}`];
  if (book.author) lines.push(`*${book.author}*`);
  lines.push('', `Exported from Folio on ${fmtDate(Date.now())} · ${highlights.length} highlight${highlights.length === 1 ? '' : 's'} · ${bookmarks.length} bookmark${bookmarks.length === 1 ? '' : 's'}`);
  let chapter = null;
  for (const h of highlights) {
    if (h.chapter && h.chapter !== chapter) { chapter = h.chapter; lines.push('', `## ${chapter}`); }
    lines.push('', ...h.text.split('\n').map((l) => `> ${l}`));
    lines.push('', `— Page ${h.page} · ${COLOR_NAMES[h.color] || 'Yellow'} highlight · ${fmtDate(h.createdAt)}`);
    if (h.note) lines.push('', `**Note:** ${h.note}`);
  }
  if (bookmarks.length) {
    lines.push('', '## Bookmarks', '');
    for (const b of bookmarks) lines.push(`- Page ${b.page}${b.label ? ` — ${b.label}` : ''}`);
  }
  return lines.join('\n') + '\n';
}

export async function exportNotes(book, notes) {
  if (!notes.some((n) => n.kind === 'highlight' || n.kind === 'bookmark')) {
    toast('There are no highlights or bookmarks in this book yet.');
    return;
  }
  const md = notesMarkdown(book, notes);
  try {
    const ok = await saveBlob(new Blob([md], { type: 'text/markdown' }), `${sanitizeFilename(book.title)} – notes.md`);
    if (ok) toast('Notes exported', { kind: 'ok' });
  } catch (e) {
    toast(e.message, { kind: 'error' });
  }
}
