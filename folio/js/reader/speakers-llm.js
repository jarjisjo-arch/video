// The small on-phone model's part in giving characters their voices (see speakers.js). The rules leave
// some lines unknown, or only know "he", "the girl" or "the doctor" said them; the model reads the passage
// with those lines numbered and says who speaks each one. Its answer is held to a grammar, so it can only
// be a name from the book (the characters met so far and names in the passage) or "unknown".

import { NARRATOR, normalizeName, personLike, voiceGender } from './speakers.js';

// lines the rules are sure of: a name right next to them, or the same speaker going on
const SURE = new Set(['after', 'before', 'split', 'continued', 'first-person']);

export const isUnsure = (s) => s.kind === 'q' && (!s.speaker || s.speaker.startsWith('#') || !SURE.has(s.how));

const reName = /(?:(?:Mr|Mrs|Ms|Miss|Dr|Sir|Lady|Lord|Captain|Colonel|Father|Mother|Aunt|Uncle|Professor|Madame|Monsieur|the)\.?\s+)?[A-Z][a-zà-ÿ’']+(?:[A-Z][a-zà-ÿ]+)*(?:\s+[A-Z][a-zà-ÿ’']+){0,2}/g;
const COMMON = new Set('The A An And But Then When Oh Yes No Well Now It He She They We You This That There Here What Why How Who Where If So As At In On To For With By Of Not Do Is Was My Your His Her Our Their I Chapter Ah Pray Indeed Sir Madam Mamma Papa'.split(' '));

/**
 * Names the model may answer with: the characters met so far (the ones who speak most first), then names
 * in the passage that look like people (titled, a known first name, or named three times or more).
 */
export function candidates(segs, cast) {
  const names = Object.keys(cast).filter((n) => !n.startsWith('#')).sort((a, b) => (cast[b].n || 0) - (cast[a].n || 0));
  const seen = new Map();
  for (const s of segs) {
    for (const m of s.text.matchAll(reName)) {
      const n = normalizeName(m[0]);
      if (!n || COMMON.has(n.split(' ')[0])) continue;
      seen.set(n, (seen.get(n) || 0) + 1);
    }
  }
  for (const [n, count] of seen) {
    if (names.includes(n)) continue;
    if (personLike(n, cast) || (count >= 3 && !/^the\s/.test(n))) names.push(n);
  }
  return names.slice(0, 30);
}

const esc = (s) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

/**
 * The request for one passage. segs: the segments of the passage (from analyzePage); those before askFrom
 * are only there for context (the end of the page before). Returns { prompt, grammar, ask: [segment, …], maxTokens } or null
 * when there is nothing to ask.
 */
export function buildRequest(segs, cast, { model = 'qwen3', askFrom = 0 } = {}) {
  const ask = segs.filter((s, i) => i >= askFrom && isUnsure(s));
  if (!ask.length) return null;
  const names = candidates(segs, cast);
  const gender = (n) => (cast[n]?.g === 'm' ? ' (man)' : cast[n]?.g === 'f' ? ' (woman)' : '');
  let para = -1;
  let text = '';
  for (const s of segs) {
    if (s.para !== para) {
      if (text) text += '\n';
      para = s.para;
    }
    const k = ask.indexOf(s);
    text += k >= 0 ? `[${k + 1}] ${s.text.trim()} ` : `${s.text.trim()} `;
  }
  const user = `Characters: ${names.map((n) => n + gender(n)).join(', ') || '(none yet)'}

Passage:
${text.trim()}

Who says each numbered line [1] to [${ask.length}]? Answer with the speaker's name for each, taken from the characters or the passage. Use "unknown" only when the passage doesn't show who it is.`;
  const prompt = model === 'qwen3'
    ? `<|im_start|>system\nYou read novels and say who speaks each line of dialogue.<|im_end|>\n<|im_start|>user\n${user}\n/no_think<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n`
    : `<|im_start|>system\nYou read novels and say who speaks each line of dialogue.<|im_end|>\n<|im_start|>user\n${user}<|im_end|>\n<|im_start|>assistant\n`;
  const choice = [...names, 'unknown'].map((n) => `"\\"${esc(n)}\\""`).join(' | ');
  const keys = ask.map((_, k) => `"\\"${k + 1}\\": " name`).join(' ", " ');
  const grammar = `root ::= "{" ${keys} "}"\nname ::= ${choice}\n`;
  return { prompt, grammar, ask, names, maxTokens: ask.length * 12 + 16 };
}

/** A line given by turn-taking: the rules' answer stands (see applyAnswer). */
export const byTurns = (s) => s.how === 'turn' && !!s.speaker && !s.speaker.startsWith('#');
/** Whether the words say a line is a man's or a woman's ("he said"): 'm', 'f' or ''. */
export const genderAsked = (s) => (s.speaker === '#he' ? 'm' : s.speaker === '#she' ? 'f' : '');

/**
 * Puts the model's answer into the segments it was asked about. Returns how many it named. Lines the rules
 * gave by turn-taking (two people talking, a line each) keep the rules' answer: there the model is wrong more
 * often than they are (eval-speakers.mjs: 90% right overall this way, against 88% taking every answer).
 */
export function applyAnswer(req, text, cast) {
  let got;
  try {
    got = JSON.parse(text);
  } catch {
    return 0;
  }
  let n = 0;
  req.ask.forEach((s, k) => {
    const name = got[String(k + 1)];
    if (!name || name === 'unknown') return;
    if (byTurns(s)) return;
    // keep a gender the rules were sure of ("he said") unless the model names someone of that gender
    const g = genderAsked(s);
    const is = voiceGender(cast[name]);
    if (g && is && is !== g) return;
    s.speaker = name;
    s.how = 'model';
    n++;
  });
  return n;
}

export { NARRATOR };
