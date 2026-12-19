// Who says each line of a story, so the natural voice can give every character a voice of their own.
//
// A page's paragraphs are cut into narration and speech (the words in quotation marks). Each piece of
// speech gets its speaker from the words around it ("said Elizabeth", "he replied", "Jane cried, …"),
// from the conversation it is part of (when two people talk, lines without a name take turns) and from
// the characters met so far. Lines the words don't settle are left unknown; the small on-phone model
// can fill those in (speakers-llm.js). castVoices() then gives each character a voice.
//
// Pure functions over plain data (no DOM): the same code runs in the app and in tests.

export const NARRATOR = '#narrator';

// ---- words --------------------------------------------------------------------------------------------

const VERBS = [
  'said', 'says', 'asked', 'asks', 'replied', 'replies', 'answered', 'answers', 'cried', 'cries', 'exclaimed',
  'whispered', 'shouted', 'called', 'added', 'continued', 'returned', 'observed', 'remarked', 'rejoined', 'retorted',
  'muttered', 'murmured', 'repeated', 'began', 'resumed', 'interrupted', 'insisted', 'explained', 'declared',
  'demanded', 'inquired', 'enquired', 'protested', 'pleaded', 'begged', 'urged', 'suggested', 'agreed', 'admitted',
  'confessed', 'announced', 'stammered', 'faltered', 'sobbed', 'sighed', 'laughed', 'screamed', 'shrieked', 'yelled',
  'groaned', 'moaned', 'snapped', 'growled', 'hissed', 'breathed', 'gasped', 'told', 'thought', 'wondered', 'warned',
  'ordered', 'commanded', 'responded', 'concluded', 'persisted', 'ventured', 'went on', 'said softly', 'spoke',
  'sang', 'roared', 'bellowed', 'grumbled', 'complained', 'chuckled', 'giggled', 'cooed', 'drawled', 'piped',
  'pursued', 'proceeded', 'interposed', 'objected', 'reasoned', 'reflected', 'mused', 'noted', 'corrected',
  'broke in', 'put in', 'cut in', 'struck in', 'chimed in', 'ejaculated', 'reiterated', 'expostulated', 'stated',
  'whimpered', 'blurted', 'thundered', 'squeaked', 'panted', 'remonstrated', 'cried out', 'called out', 'went on',
];
const VERB = `(?:${VERBS.map((v) => v.replace(' ', '\\s+')).join('|')})`;

const TITLES_M = ['Mr', 'Sir', 'Lord', 'Captain', 'Capt', 'Colonel', 'Col', 'Major', 'General', 'Sergeant', 'Father', 'Uncle', 'King', 'Prince', 'Duke', 'Count', 'Baron', 'Master', 'Brother', 'Monsieur', 'Herr', 'Señor', 'Signor', 'Lieutenant', 'Admiral', 'Reverend', 'Rev'];
const TITLES_F = ['Mrs', 'Ms', 'Miss', 'Lady', 'Madam', 'Madame', 'Mme', 'Mlle', 'Mother', 'Aunt', 'Queen', 'Princess', 'Duchess', 'Countess', 'Baroness', 'Sister', 'Mistress', 'Dame', 'Señora', 'Signora', 'Frau'];
const TITLES_X = ['Dr', 'Doctor', 'Professor', 'Prof', 'Saint', 'St', 'Judge', 'Officer', 'Nurse'];
const TITLE = `(?:${[...TITLES_M, ...TITLES_F, ...TITLES_X].join('|')})\\.?`;
// a capitalised word: Elizabeth, MacNab, O’Brien, Smith-Jones (not SHOUTED words)
const CAP = "[A-Z](?:[a-zà-ÿ]|['’][A-Z]?[a-zà-ÿ])*(?:[A-Z][a-zà-ÿ]+)*(?:-[A-Z][a-zà-ÿ]+)?(?![A-Za-zà-ÿ])";
// a name: "Elizabeth", "Mr. Bennet", "Sir William Lucas", "the Hatter", "the March Hare"
const NAME = `(?:${TITLE}\\s+${CAP}(?:\\s+${CAP}){0,2}|(?:the|The)\\s+${CAP}(?:\\s+${CAP})?|${CAP}(?:\\s+${CAP}){0,2})`;
const PRONOUN = '(?:he|she|I|they|He|She|They)';
const ROLE_F = 'wife|lady|daughter|sister|mother|aunt|niece|girl|woman|maid|queen|princess|duchess|mistress|governess|nurse|widow|bride|grandmother';
const ROLE_M = 'husband|father|brother|son|uncle|nephew|boy|man|gentleman|king|prince|duke|master|servant|footman|butler|stranger|captain|doctor|soldier|grandfather';
const ROLE = `(?:(?:his|her|their|the|my|our|your)\\s+(?:(?:old|young|little|elder|eldest|younger|youngest|poor|dear|good|other)\\s+)?(?:${ROLE_F}|${ROLE_M}))`;
const WHO = `(${NAME}|${PRONOUN}|${ROLE})`;
const ADVERB = '(?:[a-z]+ly\\s+)?';

// "…,” said Elizabeth / said she / cried his wife impatiently
const AFTER_VERB_FIRST = new RegExp(`^[\\s,—–-]*(?:${VERB})\\s+${WHO}(?![a-z])`);
// "…,” Elizabeth said / he replied / she softly whispered
const AFTER_WHO_FIRST = new RegExp(`^[\\s,—–-]*${WHO}\\s+${ADVERB}(?:${VERB})\\b`);
// Elizabeth said, “…” / Then Jane cried out: “…”
const BEFORE = new RegExp(`${WHO}\\s+${ADVERB}(?:${VERB})(?:\\s+(?:to|at|with)\\s+[^.,:;!?]{1,40})?\\s*(?:out|again|quickly|softly|slowly|quietly)?\\s*[,:—–-]\\s*$`);
// Elizabeth smiled. / She turned away. (the subject of the first sentence of the paragraph's narration)
const BEAT = new RegExp(`^\\s*(?:(?:Then|And|But|Now|At last|At length)\\s+)?${WHO}\\s+(?!(?:${VERB})\\b)[a-z]+`);

const NOT_NAMES = new Set(('The A An And But Then When Oh Yes No Well Now It He She They We You This That These Those There Here What Why How Who ' +
  'Where If So As At In On To For With By Of Not Do Does Did Is Was Were My Your His Her Our Their Its Ah Alas Indeed Pray ' +
  'Chapter CHAPTER Volume Book Part Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April ' +
  'May June July August September October November December God Heaven Heavens Lord Christmas Easter Nay Aye Ay Sure ' +
  'Perhaps Certainly Hush Come Go Look Let Dear Good Very Nothing Everything Everybody Nobody Somebody Someone Anyone Upon ' +
  'After Before Again Still Only Even Yet All Some Any Each Every Both Either Neither One Two Three Four Five Six Seven Eight ' +
  'Nine Ten First Second Last Mr Mrs Miss Sir Madam Thank Thanks Please Hello Goodbye Farewell Hurrah Bravo Why Quite Just ' +
  'Never Always Often Soon Later Today Tomorrow Yesterday Tonight Mamma Papa Mama').split(' '));

// Common given names, to guess whether a character is a man or a woman.
const FIRST_M = new Set(('john james william george charles henry thomas edward robert richard arthur frederick albert alfred harry tom jack joe joseph ' +
  'samuel peter paul david michael daniel matthew mark luke andrew stephen philip francis walter frank fred ernest harold ' +
  'herbert hugh ralph roger simon victor oliver nicholas christopher anthony benjamin bob bill dick ned ted tim sam ben ' +
  'fitzwilliam charles darcy bingley wickham collins edmund edgar heathcliff hindley linton rochester st.john ishmael ' +
  'ahab starbuck stubb queequeg victor henry robert felix william justine ernest dorian basil sherlock watson huck jim ' +
  'pip estella magwitch joe herbert gatsby nick tom').split(' '));
const FIRST_F = new Set(('mary elizabeth jane anne ann anna emma margaret catherine kate kitty lydia charlotte caroline georgiana harriet ' +
  'fanny maria julia sophia sophie susan sarah alice ellen helen eleanor marianne elinor isabella louisa lucy amelia ' +
  'emily clara laura rose rosalind beth amy jo meg josephine martha agnes edith dorothy florence grace hannah ' +
  'judith margaret nancy rebecca ruth victoria cathy catherine nelly bertha adele blanche jane diana estella daisy ' +
  'jordan myrtle justine safie agatha elizabeth lizzy lizzie eliza jenny polly molly dolly hetty betsy sally peggy').split(' '));

const reNameish = new RegExp(`^${NAME}$`);

export function genderOf(name) {
  if (!name || name === NARRATOR) return '?';
  const t = name.replace(/\./g, '').split(/\s+/);
  if (t[0] === 'the' || t[0] === 'The') {
    const role = t[t.length - 1].toLowerCase();
    if (new RegExp(`^(?:${ROLE_F})$`).test(role)) return 'f';
    if (new RegExp(`^(?:${ROLE_M})$`).test(role)) return 'm';
    return '?';
  }
  if (TITLES_M.includes(t[0])) return 'm';
  if (TITLES_F.includes(t[0])) return 'f';
  const first = (TITLES_X.includes(t[0]) ? t[1] : t[0])?.toLowerCase();
  if (FIRST_F.has(first)) return 'f';
  if (FIRST_M.has(first)) return 'm';
  return '?';
}

/** "Mr. Bennet" for "Mr Bennet"; "the Hatter" for "The Hatter"; null for words that aren't names. */
export function normalizeName(raw) {
  if (!raw) return null;
  let s = raw.replace(/\s+/g, ' ').replace(/[’']s$/, '').trim();
  s = s.replace(/^(?:Poor|Dear|Dearest|Good|Little|Old|Young|Sweet|Darling|Ah|Oh|Well|Why)\s+(?=[A-Z])/, '');
  s = s.replace(new RegExp(`^(${[...TITLES_M, ...TITLES_F, ...TITLES_X].join('|')})\\.?\\s`), '$1. ');
  s = s.replace(/^(Mr|Mrs|Ms|Dr|St|Capt|Col|Rev|Prof|Mme|Mlle)\.\s/, '$1. ').replace(/^(Sir|Lord|Lady|Miss|Madam|Madame|Captain|Colonel|Major|General|Doctor|Professor|King|Queen|Prince|Princess|Duke|Duchess|Count|Countess|Baron|Baroness|Father|Mother|Uncle|Aunt|Sister|Brother|Master|Mistress|Dame|Saint|Judge|Officer|Nurse|Sergeant|Lieutenant|Admiral|Reverend|Monsieur|Herr|Señor|Señora|Signor|Signora|Frau)\.\s/, '$1 ');
  if (/^The\s/.test(s)) s = 'the' + s.slice(3);
  const first = s.split(' ')[0];
  if (NOT_NAMES.has(first) && s.split(' ').length === 1) return null;
  if (!reNameish.test(s)) return null;
  return s;
}

// ---- cutting paragraphs into narration and speech ---------------------------------------------------------

const OPEN = '“"‘«„';
const CLOSE = '”"’»“';

/**
 * Splits one paragraph into parts { kind: 'n' | 'q', text, at } (narration and quoted speech, in order).
 * `open`: the paragraph begins inside a quotation (it went on from the page before). Returns { parts, open }
 * where `open` is true when the paragraph ends inside a quotation. `singles`: the book quotes with ‘single’ marks.
 */
export function splitParts(text, { open = false, singles = false } = {}) {
  const parts = [];
  let inQ = open;
  let start = 0;
  const push = (kind, from, to) => {
    const t = text.slice(from, to);
    if (!t.trim()) return;
    parts.push({ kind, text: t, at: from });
  };
  const opensAfter = (i) => i === 0 || /[\s([{]/.test(text[i - 1]) || (/[—–-]/.test(text[i - 1]) && /[A-Za-z]/.test(text[i + 1] || ''));
  const isOpenAt = (i) => {
    const c = text[i];
    if (singles) return c === '‘' && opensAfter(i);
    if (c === '“' || c === '«' || c === '„') return true;
    if (c === '"') return opensAfter(i);
    return false;
  };
  const isCloseAt = (i) => {
    const c = text[i];
    // in ‘single-quote’ books, ’ closes a quote unless it sits inside a word (don’t, o’clock)
    if (singles) return c === '’' && !(/[A-Za-z]/.test(text[i - 1] || '') && /[A-Za-z]/.test(text[i + 1] || ''));
    return c === '”' || c === '»' || c === '"';
  };
  for (let i = 0; i < text.length; i++) {
    if (!inQ && isOpenAt(i)) {
      push('n', start, i);
      start = i;
      inQ = true;
    } else if (inQ && i > start && isCloseAt(i)) {
      push('q', start, i + 1);
      start = i + 1;
      inQ = false;
    } else if (inQ && i === start && open && isCloseAt(i) && !isOpenAt(i)) {
      // a lone closing mark right at the start: the quotation from the page before ends here
      push('q', start, i + 1);
      start = i + 1;
      inQ = false;
    }
  }
  if (start < text.length) push(inQ ? 'q' : 'n', start, text.length);
  return { parts, open: inQ };
}

/** Whether a book writes its dialogue in ‘single’ quotation marks (most British editions) rather than “double”. */
export function usesSingleQuotes(paragraphs) {
  let single = 0;
  let double = 0;
  for (const p of paragraphs) {
    const s = p.trimStart();
    if (s.startsWith('‘')) single++;
    else if (s.startsWith('“') || s.startsWith('"')) double++;
  }
  return single > double * 2 && single >= 3;
}

// ---- working out speakers ---------------------------------------------------------------------------------------

/** A fresh state for a book, carried from page to page. */
export function newContext(cast = {}) {
  return {
    open: false, // the last paragraph ended inside a quotation
    openSpeaker: null, // who was speaking then
    recent: [], // speakers of the current conversation, most recent first
    lastSpeechPara: -9, // index of the last paragraph with speech
    paraIndex: 0,
    mentioned: { m: null, f: null, '?': null }, // the last name of each gender seen in the narration
    cast: { ...cast }, // name -> { g, n }
    singles: false,
    pending: null, // who the paragraph before said was about to speak
  };
}

function resolve(raw, ctx, exclude = null) {
  if (!raw) return null;
  const ok = (n) => !exclude || !exclude.has(n);
  const w = raw.trim();
  if (/^I$/.test(w)) return { name: NARRATOR, how: 'first-person' };
  const lower = w.toLowerCase();
  if (lower === 'he' || lower === 'she') {
    const g = lower === 'he' ? 'm' : 'f';
    const who = ctx.recent.find((n) => ok(n) && genderFor(n, ctx) === g) || (ok(ctx.mentioned[g]) ? ctx.mentioned[g] : null);
    return who ? { name: who, how: 'pronoun' } : { name: null, g };
  }
  if (lower === 'they') return null;
  const role = new RegExp(`^(?:his|her|their|the|my|our|your)\\s+(?:(?:old|young|little|elder|eldest|younger|youngest|poor|dear|good|other)\\s+)?(${ROLE_F}|${ROLE_M})$`).exec(lower);
  if (role && !/^the\s/.test(lower)) {
    const g = new RegExp(`^(?:${ROLE_F})$`).test(role[1]) ? 'f' : 'm';
    // "his wife": a woman in the conversation (or the last one named)
    const who = ctx.recent.find((n) => ok(n) && !n.startsWith('#') && genderFor(n, ctx) === g) || (ok(ctx.mentioned[g]) ? ctx.mentioned[g] : null);
    return who ? { name: who, how: 'role' } : { name: null, g };
  }
  const name = normalizeName(w);
  if (!name) return null;
  return { name: canonical(name, ctx), how: 'name' };
}

function genderFor(name, ctx) {
  if (!name) return '?';
  if (name === '#he') return 'm';
  if (name === '#she') return 'f';
  return ctx.cast[name]?.g || genderOf(name);
}

const reTitle = new RegExp(`^${TITLE}\\s+`);
const titleOf = (n) => (reTitle.exec(n)?.[0] || '').replace(/[.\s]/g, '');
const bareOf = (n) => n.replace(reTitle, '');

/**
 * The name a character is already known by: "Hood" or "Orion Hood" for "Dr. Hood", "Darcy" for "Mr. Darcy".
 * Different titles stay different people (Mrs. MacNab and Miss MacNab).
 */
function canonical(name, ctx) {
  if (ctx.cast[name]) return name;
  const t = titleOf(name);
  const bare = bareOf(name);
  const last = bare.split(' ').pop();
  const g = genderOf(name);
  let best = null;
  for (const c of Object.keys(ctx.cast)) {
    const ct = titleOf(c);
    if (t && ct && t !== ct) continue;
    const cg = ctx.cast[c].g || '?';
    if (g !== '?' && cg !== '?' && g !== cg) continue;
    const cb = bareOf(c);
    if (cb === bare || (cb.split(' ').pop() === last && (!t || !ct) && (cb.split(' ').length === 1 || bare.split(' ').length === 1))) {
      if (!best || (ctx.cast[c].n || 0) > (ctx.cast[best].n || 0)) best = c;
    }
  }
  return best || name;
}

function noteSpeaker(name, ctx) {
  if (!name || name === NARRATOR) return;
  if (name.startsWith('#')) {
    ctx.recent = [name, ...ctx.recent.filter((x) => x !== name)].slice(0, 4);
    return;
  }
  const c = ctx.cast[name] || (ctx.cast[name] = { g: genderOf(name), n: 0 });
  c.n++;
  ctx.recent = [name, ...ctx.recent.filter((x) => x !== name)].slice(0, 4);
  if (c.g !== '?') ctx.mentioned[c.g] = name;
}

const reMention = new RegExp(`(?:^|[^A-Za-z])(${NAME})`, 'g');

function noteMentions(text, ctx) {
  for (const m of text.matchAll(reMention)) {
    const name = normalizeName(m[1]);
    if (!name) continue;
    // a capitalised word at the start of a sentence is only a name if we've met it as one
    const at = m.index + m[0].indexOf(m[1]);
    const sentenceStart = at === 0 || /[.!?]\s*$/.test(text.slice(Math.max(0, at - 3), at));
    const c = canonical(name, ctx);
    if (sentenceStart && !ctx.cast[c] && genderOf(c) === '?') continue;
    const g = ctx.cast[c]?.g || genderOf(c);
    if (g !== '?') ctx.mentioned[g] = c;
  }
}

// the end of a sentence (not the full stop of "Mr." or "Dr.")
const SENTENCE_END = /(?<!\b(?:Mr|Mrs|Ms|Dr|St|Capt|Col|Rev|Prof|Mme|Mlle|Messrs|Jr|Sr|Gen|Lt|Sgt))[.!?;](?=\s|$)|[“"‘«]/;

function tagAfter(text) {
  const clause = text.split(SENTENCE_END)[0];
  const m = AFTER_VERB_FIRST.exec(clause) || AFTER_WHO_FIRST.exec(clause);
  return m ? m[1] : null;
}

function tagBefore(text) {
  const m = BEFORE.exec(text);
  return m ? m[1] : null;
}

function beat(text) {
  const m = BEAT.exec(text);
  if (!m) return null;
  const w = m[1];
  // "It was …", "There came …" aren't people
  if (/^(?:It|There|This|That|They)$/i.test(w)) return null;
  return w;
}

/**
 * Works out the speech on one page. paragraphs: the page's paragraph texts. ctx: the book's state (see
 * newContext), updated in place. Returns the page's segments, in reading order: { text (exactly as on the
 * page), kind: 'n' | 'q', para, speaker (a name, NARRATOR, or null when unknown), how, g (gender when the
 * speaker is unknown but known to be a man or a woman), q (the number of the quotation on the page) }.
 */
// a name the speaker calls someone by: “My dear Mr. Bennet, …”, “…, Lizzy.”, “Mr. Bennet, how can you …”
const VOCATIVE = new RegExp(`(?:^[“"‘«]?\\s*(?:(?:Oh|O|Ah|Well|Yes|No|Why|Nay|Pray|Now|Come|But),?\\s+)?(?:[Mm]y\\s+(?:dear|dearest|good|poor|dear\\s+good)\\s+)?(${NAME})\\s*,|,\\s*(?:my\\s+(?:dear|dearest|good|poor)\\s+)?(${NAME})\\s*[.!?]\\s*[”"’»]?\\s*$|,\\s*(${TITLE}\\s+${CAP}|${CAP})\\s*,)`);

/** Whether a word looks like a person's name, not just a capitalised word: titled, a known first name, or met before. */
function plausibleName(name, ctx) {
  if (!name) return false;
  if (ctx.cast[name]) return true;
  if (reTitle.test(name)) return true;
  const first = name.split(' ')[0].toLowerCase();
  return FIRST_M.has(first) || FIRST_F.has(first);
}

/** Whether a name in a passage is likely a person: met as a speaker, titled, or a known first name. */
export function personLike(name, cast = {}) {
  if (!name) return false;
  if (cast[name]) return true;
  if (reTitle.test(name)) return true;
  if (/^the\s/.test(name)) return false;
  const first = name.split(' ')[0].toLowerCase();
  return FIRST_M.has(first) || FIRST_F.has(first);
}

function addressee(quote, ctx) {
  const m = VOCATIVE.exec(quote);
  const raw = m && (m[1] || m[2] || m[3]);
  if (!raw) return null;
  const name = normalizeName(raw);
  if (!name || /^(?:Sir|Madam|Ma’am|Papa|Mamma|Mama|Mother|Father|Dear)$/i.test(name)) return null;
  const c = canonical(name, ctx);
  return plausibleName(c, ctx) ? c : null;
}

const GENERIC = { m: '#he', f: '#she' }; // someone, a man or a woman, the words don't name

export function analyzePage(paragraphs, ctx) {
  const segs = [];
  let qn = 0;
  const firstOfPara = []; // [{ para, seg (index into segs), speaker, how, to (who they talk to) }] for the turns pass
  for (const raw of paragraphs) {
    const text = raw || '';
    const para = ctx.paraIndex++;
    const startsOpen = ctx.open;
    const { parts, open } = splitParts(text, { open: ctx.open, singles: ctx.singles });
    const lead = parts[0]?.kind === 'n' ? parts[0].text : ''; // narration before the first quotation
    const found = new Map(); // part index -> { speaker, how, g }
    let prevQ = null; // the speaker of the paragraph's last quotation so far
    let prevQi = -1;
    const spokenTo = new Set(parts.filter((p) => p.kind === 'q').map((p) => addressee(p.text, ctx)).filter(Boolean));
    let to = spokenTo.size ? [...spokenTo][0] : null;
    parts.forEach((part, i) => {
      if (part.kind !== 'q') return;
      const after = parts[i + 1]?.kind === 'n' ? parts[i + 1].text : '';
      const before = parts[i - 1]?.kind === 'n' ? parts[i - 1].text : '';
      let who = null;
      let how = null;
      let g = null;
      const tryWho = (rawWho, kind) => {
        if (who || !rawWho) return;
        const r = resolve(rawWho, ctx, spokenTo);
        if (!r) return;
        if (r.name) {
          who = r.name;
          how = kind;
        } else if (r.g && !g) g = r.g;
      };
      const tryBeat = (rawWho) => {
        if (who || !rawWho) return;
        const r = resolve(rawWho, ctx, spokenTo);
        if (r?.name && (r.how !== 'name' || plausibleName(r.name, ctx))) {
          who = r.name;
          how = 'beat';
        }
      };
      const adjacent = prevQi >= 0 && i === prevQi + 1; // “…” “…”: merged lines of two people
      const vocative = addressee(part.text, ctx);
      // a tag of its own comes first (two people's lines can share a paragraph: “Yes,” said John. “No,” said Mary.)
      tryWho(tagAfter(after), 'after');
      // the quotation going on after a tag: “Well,” said she, “I don't know.”
      if (!who && prevQi >= 0 && i === prevQi + 2 && prevQ && tagAfter(parts[i - 1].text)) {
        who = prevQ;
        how = 'split';
      }
      tryWho(tagBefore(before), 'before');
      // introduced by the paragraph before: “Dr Hood studied him … but he only answered:”
      if (!who && prevQi < 0 && ctx.pending) {
        who = ctx.pending;
        how = 'introduced';
      }
      // a quotation going on from the paragraph (or the page) before
      if (!who && i === 0 && startsOpen && ctx.openSpeaker) {
        who = ctx.openSpeaker;
        how = 'continued';
      }
      // Elizabeth smiled. “…” (an action just before the first words)
      if (!who && prevQi < 0 && i === 1 && lead.length < 160) tryBeat(beat(lead));
      // “…” She nodded. (a short action right after, ending the paragraph)
      if (!who && prevQi < 0 && i === parts.length - 2 && after.length < 100) tryBeat(beat(after));
      // turns: when two people talk, a line without a name is the other one's
      if (!who && (adjacent || prevQi < 0)) {
        const conversing = adjacent || ctx.lastSpeechPara >= para - 1;
        const last = adjacent ? prevQ : ctx.recent[0];
        let other = ctx.recent.find((n) => n !== last);
        if (vocative && vocative === other) other = last !== vocative ? last : null; // they don't talk to themselves
        if (conversing && last && other && !spokenTo.has(other) && (!g || genderFor(other, ctx) === g)) {
          who = other;
          how = 'turn';
        }
      }
      // more speech after narration in the same paragraph, without a tag: the same speaker
      if (!who && prevQ && !adjacent) {
        who = prevQ;
        how = 'same';
      }
      // "he said", "said his wife" with nobody to match: someone, at least a man or a woman
      if (!who && g) {
        who = GENERIC[g];
        how = 'gender';
      }
      if (who) noteSpeaker(who, ctx);
      found.set(i, { speaker: who, how, g: who ? null : g });
      prevQ = who;
      prevQi = i;
      ctx.lastSpeechPara = para;
    });
    if (found.size) {
      const firstI = [...found.keys()][0];
      const f = found.get(firstI);
      firstOfPara.push({ para, seg: segs.length + firstI, speaker: f.speaker, how: f.how, to, adjacent: false, merged: [...found.keys()].some((k, j, arr) => j > 0 && k === arr[j - 1] + 1) });
      if (to && to !== f.speaker && !ctx.recent.includes(to)) ctx.recent = [...ctx.recent.slice(0, 1), to, ...ctx.recent.slice(1)].slice(0, 4);
    }
    parts.forEach((part, i) => {
      if (part.kind === 'q') segs.push({ text: part.text, kind: 'q', para, q: qn++, ...found.get(i) });
      else segs.push({ text: part.text, kind: 'n', para, speaker: NARRATOR, how: null, g: null, q: null });
    });
    for (const part of parts) if (part.kind === 'n') noteMentions(part.text, ctx);
    // a paragraph of narration alone loosens the conversation's turn-taking
    if (!found.size && text.trim().length > 60) ctx.recent = ctx.recent.slice(0, 2);
    // narration ending “… he answered:” introduces the speaker of the next paragraph
    ctx.pending = null;
    if (!found.size && new RegExp(`\\b(?:${VERB})\\b[^.!?]{0,60}:\\s*$`).test(text)) {
      const subject = beat(text);
      const r = subject && resolve(subject, ctx);
      if (r?.name && (r.how !== 'name' || plausibleName(r.name, ctx))) ctx.pending = r.name;
      else {
        const tag = tagBefore(text);
        const t = tag && resolve(tag, ctx);
        if (t?.name) ctx.pending = t.name;
      }
    }
    ctx.open = open;
    ctx.openSpeaker = open ? prevQ : null;
  }
  turnsBackwards(segs, firstOfPara);
  return segs;
}

/**
 * In a run of paragraphs of speech between two people, lines nobody is named for take turns: from a line
 * whose speaker is known, the paragraph before was the other person's, and the one before that theirs.
 */
function turnsBackwards(segs, firsts) {
  let start = 0;
  for (let i = 1; i <= firsts.length; i++) {
    if (i < firsts.length && firsts[i].para === firsts[i - 1].para + 1) continue;
    const run = firsts.slice(start, i);
    start = i;
    if (run.length < 2) continue;
    const named = run.filter((r) => r.speaker && !r.speaker.startsWith('#') && r.how !== 'turn' && r.how !== 'same');
    const people = [...new Set(named.map((r) => r.speaker))];
    for (const r of run) if (r.to && !people.includes(r.to)) people.push(r.to);
    if (people.length !== 2) continue;
    // the named lines must agree with taking turns, or this is more than two people talking
    const anchor = run.findIndex((r) => named.includes(r));
    if (anchor < 0) continue;
    const at = (j) => ((j - anchor) % 2 === 0 ? run[anchor].speaker : people.find((p) => p !== run[anchor].speaker));
    if (!named.every((r) => at(run.indexOf(r)) === r.speaker)) continue;
    if (run.some((r) => r.merged)) continue;
    run.forEach((r, j) => {
      if (r.speaker && !r.speaker.startsWith('#') && r.how !== 'turn') return;
      const who = at(j);
      if (r.to && r.to === who) return;
      // every quotation of that paragraph without a speaker of its own
      for (const s of segs) {
        if (s.para !== r.para || s.kind !== 'q') continue;
        if (s.speaker && !s.speaker.startsWith('#') && s.how !== 'turn' && s.how !== 'same') continue;
        s.speaker = who;
        s.how = 'turns';
        s.g = null;
      }
    });
  }
}

// ---- men and women ------------------------------------------------------------------------------------------------

/**
 * Whether a character is a man or a woman, when the name doesn't say ("the Hatter", "Hood"): from the
 * narration, "the Hatter opened his eyes", "added the Dormouse, who seemed to be talking in his sleep". A he
 * or she counts when it comes soon after the name, before anyone else is named; two such, and three times as
 * many as the other, settle it. pages: [[key, segments]]; seen: a Map (name -> keys already read), kept by the
 * caller between calls. What it learns goes in the character's lg, for choosing a voice; working out who
 * speaks keeps to what the names say (it does better that way). Returns true when a gender was settled.
 */
export function learnGenders(cast, pages, seen) {
  const names = Object.keys(cast).filter((n) => !n.startsWith('#'));
  const known = (c) => c.g === 'm' || c.g === 'f' || c.lg === 'm' || c.lg === 'f';
  const unknown = names.filter((n) => !known(cast[n]));
  if (!unknown.length) return false;
  const res = new Map();
  const reFor = (name) => {
    if (!res.has(name)) {
      // "Dr. Hood" is also "Dr Hood" and "Hood"; "the Hatter" also "The Hatter"
      const words = name.split(' ');
      const forms = [name];
      const title = words[0].replace(/\.$/, '');
      if (words.length > 1 && [...TITLES_M, ...TITLES_F, ...TITLES_X].includes(title)) forms.push(words.slice(1).join(' '));
      const alt = forms.map((f) => f.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\./g, '\\.?').replace(/^the /, '[Tt]he ')).join('|');
      res.set(name, new RegExp(`(?<![A-Za-z])(?:${alt})(?![A-Za-z])`, 'g'));
    }
    return res.get(name);
  };
  const at = (text, name) => [...text.matchAll(reFor(name))].map((m) => [m.index, m.index + m[0].length]);
  let changed = false;
  for (const name of unknown) {
    const c = cast[name];
    const read = seen.get(name) || new Set();
    seen.set(name, read);
    for (const [key, segs] of pages) {
      if (read.has(key)) continue;
      read.add(key);
      for (const s of segs) {
        if (s.kind !== 'n' || known(c)) continue;
        const text = s.text;
        for (const [, end] of at(text, name)) {
          let stop = Math.min(text.length, end + 80);
          for (const other of names) {
            if (other === name) continue;
            const o = at(text.slice(end, stop), other)[0];
            if (o) stop = Math.min(stop, end + o[0]);
          }
          const tail = text.slice(end, stop);
          const m = /\b(?:he|him|his|himself)\b/i.test(tail);
          const f = /\b(?:she|her|hers|herself)\b/i.test(tail);
          if (m === f) continue;
          c.vm = (c.vm || 0) + (m ? 1 : 0);
          c.vf = (c.vf || 0) + (f ? 1 : 0);
          const g = c.vm >= 2 && c.vm >= c.vf * 3 ? 'm' : c.vf >= 2 && c.vf >= c.vm * 3 ? 'f' : null;
          if (g) {
            c.lg = g;
            delete c.vm;
            delete c.vf;
            changed = true;
            break;
          }
        }
      }
    }
  }
  return changed;
}

// ---- voices for the characters ------------------------------------------------------------------------------------

// Kokoro v1.0's English voices (its speaker numbers), best first, as its makers grade them.
export const VOICES = [
  { id: 3, key: 'af_heart', name: 'Heart', g: 'f', accent: 'us' },
  { id: 2, key: 'af_bella', name: 'Bella', g: 'f', accent: 'us' },
  { id: 6, key: 'af_nicole', name: 'Nicole', g: 'f', accent: 'us' },
  { id: 1, key: 'af_aoede', name: 'Aoede', g: 'f', accent: 'us' },
  { id: 5, key: 'af_kore', name: 'Kore', g: 'f', accent: 'us' },
  { id: 9, key: 'af_sarah', name: 'Sarah', g: 'f', accent: 'us' },
  { id: 7, key: 'af_nova', name: 'Nova', g: 'f', accent: 'us' },
  { id: 0, key: 'af_alloy', name: 'Alloy', g: 'f', accent: 'us' },
  { id: 10, key: 'af_sky', name: 'Sky', g: 'f', accent: 'us' },
  { id: 4, key: 'af_jessica', name: 'Jessica', g: 'f', accent: 'us' },
  { id: 8, key: 'af_river', name: 'River', g: 'f', accent: 'us' },
  { id: 14, key: 'am_fenrir', name: 'Fenrir', g: 'm', accent: 'us' },
  { id: 16, key: 'am_michael', name: 'Michael', g: 'm', accent: 'us' },
  { id: 18, key: 'am_puck', name: 'Puck', g: 'm', accent: 'us' },
  { id: 12, key: 'am_echo', name: 'Echo', g: 'm', accent: 'us' },
  { id: 13, key: 'am_eric', name: 'Eric', g: 'm', accent: 'us' },
  { id: 15, key: 'am_liam', name: 'Liam', g: 'm', accent: 'us' },
  { id: 17, key: 'am_onyx', name: 'Onyx', g: 'm', accent: 'us' },
  { id: 19, key: 'am_santa', name: 'Santa', g: 'm', accent: 'us' },
  { id: 11, key: 'am_adam', name: 'Adam', g: 'm', accent: 'us' },
  { id: 21, key: 'bf_emma', name: 'Emma', g: 'f', accent: 'gb' },
  { id: 22, key: 'bf_isabella', name: 'Isabella', g: 'f', accent: 'gb' },
  { id: 20, key: 'bf_alice', name: 'Alice', g: 'f', accent: 'gb' },
  { id: 23, key: 'bf_lily', name: 'Lily', g: 'f', accent: 'gb' },
  { id: 25, key: 'bm_fable', name: 'Fable', g: 'm', accent: 'gb' },
  { id: 26, key: 'bm_george', name: 'George', g: 'm', accent: 'gb' },
  { id: 27, key: 'bm_lewis', name: 'Lewis', g: 'm', accent: 'gb' },
  { id: 24, key: 'bm_daniel', name: 'Daniel', g: 'm', accent: 'gb' },
];
export const voiceById = (id) => VOICES.find((v) => v.id === id) || VOICES[0];

/**
 * Gives each character a voice. cast: the book's characters { name: { g, n, v? } } (v: a voice already
 * given, kept so a character always sounds the same). narrator: the narrator's voice id. Voices come from
 * the narrator's accent first, best first, men's voices for men and women's for women; the narrator's own
 * voice is kept for the narrator. Characters met most often are cast first. Returns the cast with v set.
 */
export function castVoices(cast, narrator) {
  const nv = voiceById(narrator);
  const order = (g) => [
    ...VOICES.filter((v) => v.g === g && v.accent === nv.accent && v.id !== nv.id),
    ...VOICES.filter((v) => v.g === g && v.accent !== nv.accent),
  ];
  const pools = { m: order('m'), f: order('f') };
  const used = new Set(Object.values(cast).map((c) => c.v).filter((v) => v != null));
  const names = Object.keys(cast).filter((n) => cast[n].v == null).sort((a, b) => (cast[b].n || 0) - (cast[a].n || 0));

  for (const name of names) {
    const c = cast[name];
    const g = voiceGender(c) || guessGender(name);
    const pool = pools[g];
    const free = pool.find((v) => !used.has(v.id));
    // more characters than voices: share, spread over the pool
    const pick = free || pool[(hash(name) % pool.length)];
    c.v = pick.id;
    used.add(pick.id);
  }
  return cast;
}

/** A man's or a woman's voice for a character: from the name, or from the narration (learnGenders). */
export const voiceGender = (c) => (c?.g === 'm' || c?.g === 'f' ? c.g : c?.lg === 'm' || c?.lg === 'f' ? c.lg : null);

// Until the narration says, a character whose name doesn't tell gets a man's voice (most unnamed "the X"
// characters and bare surnames in fiction are men), unless the name looks like a woman's (Maria, Juliette, Christine).
const guessGender = (name) => (/^[A-Z][a-z]+(?:a|ette|elle|ine|een)$/.test(name) ? 'f' : 'm');

/** The voice for a line nobody could put a name to: a man's or a woman's if that is known, else one of each in turn. */
export function unknownVoice(narrator, g, para) {
  const nv = voiceById(narrator);
  const pick = (gg) => VOICES.find((v) => v.g === gg && v.accent === nv.accent && v.id !== nv.id) || VOICES.find((v) => v.g === gg && v.id !== nv.id);
  if (g === 'm' || g === 'f') return pick(g).id;
  return pick(nv.g === 'f' ? 'm' : 'f').id;
}

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return Math.abs(h);
}
