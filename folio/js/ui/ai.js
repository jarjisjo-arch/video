// Ask Claude about a passage or a page. Only offered where the host provides
// Claude (Bookden hosted on claude.ai); each answer uses the reader's own
// Claude usage, and the host asks before the first one.

import { html, useState, useEffect, useRef } from '../lib.js';
import { Icon } from '../icons.js';
import { Sheet, toast } from './overlay.js';
import { platform } from '../platform.js';
import { state } from '../store.js';
import { t, getLang } from '../i18n.js';

let disabled = false;
export const aiAvailable = () => !!platform.caps.sample && !disabled && state.settings.ai?.enabled !== false;

// Translations go into Bookden's language when that is Arabic, otherwise into the device's language.
const targetLang = () => (getLang() === 'ar' ? 'ar' : ((navigator.language || 'en').split('-')[0] || 'en'));
function langName(code, inLang) {
  try { return new Intl.DisplayNames([inLang], { type: 'language' }).of(code) || code; }
  catch { return code === 'ar' ? 'Arabic' : 'English'; }
}

const ACTIONS = [
  { id: 'explain', label: 'Explain', icon: 'sparkles' },
  { id: 'summarize', label: 'Summarize', icon: 'text' },
  { id: 'define', label: 'Define', icon: 'book' },
  { id: 'translate', label: 'Translate to {lang}', icon: 'globe' },
];

function promptFor(kind, { title, author, page, passage, question, isPage }) {
  const book = `the book “${title}”${author ? ` by ${author}` : ''}`;
  const src = isPage ? `Text of page ${page}` : `Passage (page ${page})`;
  const body = `${src}:\n"""\n${passage}\n"""`;
  // Answers come in Bookden's language.
  const style = `Write plain prose for a curious reader. Use short paragraphs or a short bulleted list. No headings, no preamble.${getLang() === 'ar' ? ' Write your answer in Arabic.' : ''}`;
  const LANG = langName(targetLang(), 'en');
  switch (kind) {
    case 'summarize':
      return `Summarize this ${isPage ? 'page' : 'passage'} from ${book} in 3 to 6 bullet points that start with "- ". Keep each bullet to one sentence.${getLang() === 'ar' ? ' Write the bullets in Arabic.' : ''}\n\n${body}`;
    case 'define':
      return `A reader of ${book} wants to understand the key word or phrase in this passage. Give its meaning as used here in one or two sentences, then its general dictionary meaning in one sentence. ${style}\n\n${body}`;
    case 'translate':
      return `Translate this ${isPage ? 'page' : 'passage'} from ${book} into ${LANG}. Reply with the translation only.\n\n${body}`;
    case 'ask':
      return `A reader of ${book} has a question about the text below. Answer it directly and briefly using the text and general knowledge; say so if the text doesn't answer it. ${style}\n\n${body}\n\nQuestion: ${question}`;
    default:
      return `Explain this ${isPage ? 'page' : 'passage'} from ${book} so it is easy to understand: what it says, any hard words or references, and why it matters in context. Keep it under 180 words. ${style}\n\n${body}`;
  }
}

const ERRORS = {
  not_granted: 'Claude isn’t allowed for Bookden here. You can turn it on from this page’s permissions.',
  sampling_disabled: 'Claude isn’t available on this account.',
  rate_limited: 'Too many questions in a short time. Try again in a minute.',
  session_expired: 'Your claude.ai session expired. Sign in again and retry.',
  prompt_too_large: 'That’s too much text to send at once. Select a shorter passage.',
  refused: 'Claude couldn’t answer that one. Try asking differently.',
  empty_completion: 'Claude didn’t return an answer. Try a shorter passage.',
};

function Answer({ text }) {
  const lines = text.replace(/\*\*(.+?)\*\*/g, '$1').split('\n');
  const out = [];
  let list = null;
  lines.forEach((raw, i) => {
    const line = raw.trim();
    const m = line.match(/^(?:[-*•]|\d+[.)])\s+(.*)$/);
    if (m) {
      if (!list) { list = []; out.push({ list }); }
      list.push(m[1]);
    } else {
      list = null;
      if (line) out.push({ p: line, i });
    }
  });
  return html`<div class="ai-answer" dir="auto">${out.map((b, i) => (b.list
    ? html`<ul key=${i}>${b.list.map((li, j) => html`<li key=${j}>${li}</li>`)}</ul>`
    : html`<p key=${i}>${b.p}</p>`))}</div>`;
}

export function AiPanel({ book, ctx, onClose, initial = 'explain' }) {
  const [kind, setKind] = useState(null);
  const [question, setQuestion] = useState('');
  const [answer, setAnswer] = useState('');
  const [status, setStatus] = useState('idle'); // idle | thinking | streaming | done | error
  const [error, setError] = useState('');
  const ctl = useRef(null);

  const run = async (k, q = '') => {
    const sample = platform.caps.sample;
    if (!sample) return;
    ctl.current?.abort();
    const c = new AbortController();
    ctl.current = c;
    setKind(k);
    setAnswer('');
    setError('');
    setStatus('thinking');
    const prompt = promptFor(k, { title: book.title, author: book.author, page: ctx.page, passage: ctx.text.slice(0, 12000), question: q, isPage: ctx.isPage });
    try {
      const r = await sample(prompt, {
        signal: c.signal,
        modelTier: k === 'define' || k === 'translate' ? 'quick' : 'default',
        onText: ({ text }) => { setStatus('streaming'); setAnswer(text); },
      });
      if (c.signal.aborted) return;
      setAnswer(r.text);
      setStatus('done');
    } catch (e) {
      if (e?.code === 'cancelled') { setStatus(answer ? 'done' : 'idle'); return; }
      if (e?.text) setAnswer(e.text);
      if (['not_granted', 'sampling_disabled', 'not_declared', 'capability_disabled', 'capability_removed'].includes(e?.code)) disabled = true;
      setError(t(ERRORS[e?.code] || 'Something went wrong reaching Claude. Try again.'));
      setStatus('error');
    }
  };

  useEffect(() => {
    if (initial) run(initial);
    return () => ctl.current?.abort();
  }, []);

  const copy = async () => {
    try { await navigator.clipboard.writeText(answer); toast(t('Copied')); } catch { toast(t('Select the text to copy it.')); }
  };

  return html`
    <${Sheet} title=${t('Ask Claude')} variant="side" onClose=${onClose} cls="ai-sheet">
      <blockquote class="quote quote-small" dir="auto">${ctx.isPage ? t('Page {page}', { page: ctx.page }) : ctx.text.length > 280 ? ctx.text.slice(0, 280) + '…' : ctx.text}</blockquote>
      <div class="ai-actions">
        ${ACTIONS.map((a) => html`<button key=${a.id} type="button" class=${'chip' + (kind === a.id ? ' on' : '')} onClick=${() => run(a.id)}>
          <${Icon} name=${a.icon} /><span>${t(a.label, { lang: langName(targetLang(), getLang()) })}</span></button>`)}
      </div>
      <form class="ai-ask" onSubmit=${(e) => { e.preventDefault(); if (question.trim()) run('ask', question.trim()); }}>
        <input id="ai-question" class="input" dir="auto" placeholder=${t('Ask a question about this text')} value=${question}
          onInput=${(e) => setQuestion(e.currentTarget.value)} />
        <button class="btn btn-primary" type="submit" disabled=${!question.trim()}>${t('Ask')}</button>
      </form>
      <div class="ai-out" aria-live="polite">
        ${status === 'thinking' ? html`<p class="ai-thinking"><span class="spinner"></span>${t('Thinking…')}</p>` : null}
        ${answer ? html`<${Answer} text=${answer} />` : null}
        ${error ? html`<p class="ai-error"><${Icon} name="alert" />${error}</p>` : null}
        <div class="ai-tools">
          ${status === 'thinking' || status === 'streaming'
            ? html`<button class="btn btn-sm" type="button" onClick=${() => ctl.current?.abort()}><${Icon} name="stop" /><span>${t('Stop')}</span></button>`
            : null}
          ${answer && status !== 'thinking' && status !== 'streaming'
            ? html`<button class="btn btn-sm" type="button" onClick=${copy}><${Icon} name="copy" /><span>${t('Copy answer')}</span></button>`
            : null}
        </div>
      </div>
      <p class="ai-foot">${t('Answers come from Claude and can be wrong. Each one uses your Claude usage.')}</p>
    </${Sheet}>`;
}
