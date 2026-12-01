// Full-text search inside a book, with a snippet around every match.

import { pagePlainText } from '../pdf.js';

// Lower-case and strip accents without changing string length, so match
// positions line up with the original text.
function foldKeepLength(s) {
  return s.replace(/[^\u0000-\u007f]/g, (ch) => {
    const base = ch.normalize('NFD')[0];
    return base && base.length === 1 ? base : ch;
  }).toLowerCase();
}

export async function searchDoc(doc, query, { onProgress, signal, limit = 400, perPage = 25 } = {}) {
  const q = foldKeepLength(query.trim().replace(/\s+/g, ' '));
  if (!q) return { results: [], truncated: false };
  const results = [];
  const total = doc.numPages;
  for (let p = 1; p <= total; p++) {
    if (signal?.aborted) return { results, truncated: false, aborted: true };
    const text = await pagePlainText(doc, p);
    const hay = foldKeepLength(text);
    let i = hay.indexOf(q);
    let n = 0;
    while (i !== -1 && n < perPage) {
      const start = Math.max(0, i - 70);
      const end = Math.min(text.length, i + q.length + 90);
      results.push({
        page: p,
        before: (start > 0 ? '…' : '') + text.slice(start, i).replace(/^\S*\s/, start > 0 ? '' : '$&'),
        match: text.slice(i, i + q.length),
        after: text.slice(i + q.length, end) + (end < text.length ? '…' : ''),
      });
      n++;
      if (results.length >= limit) return { results, truncated: true };
      i = hay.indexOf(q, i + q.length);
    }
    if (p % 8 === 0 || p === total) {
      onProgress?.(p / total, results.length);
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  return { results, truncated: false };
}
