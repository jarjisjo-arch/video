// Who says each line of a story, worked out by an AI that reads the whole passage (ModernBookNLP's model, trained on
// 22 novels for exactly this; folio-android/native/who/who.cpp runs it on the phone). It reads up to 2,000 words at a
// time. For every piece of speech it scores every place around it where somebody is named: "Nastasya", "his mother",
// "the girl", "she". Its scores alone decide who speaks; no rule here overrules them.
//
// This file gets the book's text ready for it and says who the names belong to: words and marks apart and straight
// quotation marks, as in the novels it learned from, the pieces of speech, and everyone who is named. The same text
// goes to the phone whether a page is read aloud at once or a whole chapter is prepared.
//
// Pure functions over plain data (no DOM): the same code runs in the app and in tests.

import { NARRATOR, NAME, reTitle, NOT_NAMES, normalizeName, genderOf, knownFirstName, isRole, guessGender, GRANDMOTHER, GRANDFATHER } from './speakers.js';

const WINDOW = 2000; // words it reads at once: the more it sees, the better it knows who is who
const AROUND = 512; // words of the passage before that it sees again, so a conversation isn't cut off from its start
const HEAD = 160; // of a long speech (a letter, a tale told) its beginning and its end are enough to tell whose it is
const TAIL = 60;

// ---- words and marks ---------------------------------------------------------------------------------------------

const TITLES = 'Mr|Mrs|Ms|Dr|St|Messrs|Mme|Mlle|Prof|Rev|Hon|Capt|Col|Gen|Lt|Sgt|Jr|Sr|Esq';
const RE_WORD = new RegExp(`(?:${TITLES})\\.|\\p{L}[\\p{L}\\p{M}\\p{N}]*(?:['’](?!(?:s|m|re|ve|ll|d|t)(?!\\p{L}))\\p{L}+)*|\\p{N}+(?:[.,:]\\p{N}+)*|\\.{3,}|…|-{2,}|[—–―]|\\S`, 'gu');
const straight = (s) => s.replace(/[“”„‟«»]/g, '"').replace(/[‘’‚‛]/g, "'").replace(/[—–―]/g, '--').replace(/…/g, '...');

/**
 * A text cut into words and marks: [{ w, a, b }], w as the model reads it, a and b where it stands in the text.
 * "I don’t know,” is six of them: I, do, n't, know, the comma and the mark. speech: the text is a piece of speech, so its
 * first and last marks are quotation marks, also in books that use ‘single’ ones (singles).
 */
export function wordsOf(text, { speech = false, singles = false } = {}) {
  const out = [];
  for (const m of text.matchAll(RE_WORD)) {
    const a = m.index;
    const b = a + m[0].length;
    const prev = out[out.length - 1];
    if (prev && a < prev.b) continue; // the rest of a contraction
    if (/^['’]$/.test(m[0]) && prev?.b === a && /\p{L}$/u.test(prev.w)) {
      const s = /^(?:s|m|re|ve|ll|d)(?!\p{L})/iu.exec(text.slice(b));
      if (s) { out.push({ w: `'${s[0]}`, a, b: b + s[0].length }); continue; }
      if (/^t(?!\p{L})/iu.test(text.slice(b)) && /.n$/i.test(prev.w)) { // do n't
        prev.w = prev.w.slice(0, -1);
        prev.b--;
        out.push({ w: "n't", a: a - 1, b: b + 1 });
        continue;
      }
    }
    if (/^cannot$/i.test(m[0])) { out.push({ w: m[0].slice(0, 3), a, b: a + 3 }, { w: m[0].slice(3), a: a + 3, b }); continue; }
    out.push({ w: straight(m[0]), a, b });
  }
  if (singles) for (const x of out) if (x.w === '"') x.w = "'"; // a quotation inside the speech
  if (speech && out.length) {
    if (/^\s*[“"‘«„]/.test(text)) out[0].w = '"';
    if (out.length > 1 && /[”"’»]\s*$/.test(text)) out[out.length - 1].w = '"';
  }
  return out;
}

// ---- everyone who is named ------------------------------------------------------------------------------------------

const WOMEN = 'wife|lady|daughter|sister|mother|aunt|niece|girl|woman|maid|queen|princess|duchess|mistress|governess|nurse|widow|bride|grandmother|landlady|hostess|waitress|nun|matron|housekeeper|housemaid|countess|baroness|actress|heiress|mother-in-law|daughter-in-law|sister-in-law|stepmother|stepdaughter|stepsister|godmother|granddaughter|ancestress|abbess|prioress|witch|chambermaid|barmaid|parlourmaid|kitchenmaid|nursemaid|milkmaid|charwoman|washerwoman|laundress|seamstress|dressmaker|midwife|shopgirl|schoolgirl|stewardess|empress|marchioness|proprietress|shepherdess|fiancée|ladyship|matriarch|spinster';
const MEN = 'husband|father|brother|son|uncle|nephew|boy|man|gentleman|king|prince|duke|master|footman|butler|captain|soldier|grandfather|landlord|innkeeper|policeman|constable|inspector|porter|driver|cabman|coachman|priest|vicar|parson|clergyman|monk|schoolmaster|sergeant|lieutenant|colonel|sailor|workman|lad|fellow|beadle|gardener|groom|jailer|gaoler|postman|baron|headmaster|rector|curate|coroner|barman|chairman|foreman|squire|knight|emperor|father-in-law|son-in-law|brother-in-law|stepfather|stepson|stepbrother|godfather|grandson|chaplain|bishop|archbishop|friar|abbot|deacon|verger|sexton|undertaker|gravedigger|robber|thief|burglar|housebreaker|turnkey|valet|steward|bailiff|sheriff|marshal|magistrate|solicitor|attorney|barrister|corporal|admiral|commander|skipper|boatswain|mariner|seaman|fisherman|boatman|ferryman|farmer|miller|baker|butcher|barber|tailor|cobbler|shoemaker|blacksmith|carpenter|mason|huntsman|gamekeeper|shepherd|coachbuilder|postmaster|stationmaster|ostler|hangman|executioner|watchman|sentry|sentinel|trooper|schoolboy|errand-boy|page|conductor|chauffeur|lordship|count|earl|viscount|marquis|sultan|rajah|nawab|wizard';
const EITHER = 'servant|stranger|doctor|officer|clerk|student|waiter|teacher|professor|lawyer|judge|general|major|peasant|merchant|shopkeeper|beggar|child|youth|visitor|guest|secretary|president|manager|surgeon|cook|messenger|cousin|friend|neighbour|neighbor|comrade|companion|croupier|voice|host|speaker|narrator|detective|patient|prisoner|passenger|owner|editor|artist|painter|poet|author|assistant|attendant|engineer|pilot|keeper|tavern-keeper|guard|guide|critic|partner|newcomer|pupil|scholar|tutor|apprentice|proprietor|lodger|tenant|landowner|thief|spy|hunter|pilgrim|hermit|pedlar|peddler|chemist|apothecary|physician|banker|cashier|broker|salesman|reporter|journalist|correspondent|printer|publisher|bookseller|singer|musician|fiddler|drummer|clown|dancer|orphan|dwarf|giant|ghost|fairy|mate|assassin|murderer|accuser|witness|interpreter|ambassador|governor|minister|mayor|councillor';
const PERSON = `${WOMEN}|${MEN}|${EITHER}`;
const SMALL = '(?:the|an?|his|her|their|my|our|your|its|this|that|of|and|or|but|is|was|to|in|on|at|by|for|from|with|as|who|whom|which|not|no|than|like)'; // "that the man" is two
const reRole = new RegExp(`(?<![\\p{L}’'-])((?:[Hh]is|[Hh]er|[Tt]heir|[Tt]he|[Mm]y|[Oo]ur|[Yy]our|[Aa]n?|[Tt]his|[Tt]hat)\\s+(?:(?!${SMALL}\\s)\\p{Ll}[\\p{Ll}-]*\\s+){0,2}?(?:${PERSON}))(?![\\p{L}-])`, 'gu');
const reNames = new RegExp(`(?<![\\p{L}\\p{N}’'-])(${NAME})`, 'gu');
const rePronoun = /(?<![\p{L}’'-])(?:he|him|his|himself|she|her|herself|I|me|my|myself|He|His|Him|She|Her|My)(?![\p{L}’'-])/gu;
const SENTENCE_START = /(?:^|[.!?:;…][”"’'»)\]]*\s*|[“"‘«(—–]\s*|--\s*)$/;
const NOT_A_PERSON = /^(?:English|French|German|Russian|Italian|American|Spanish|Indian|Dutch|Irish|Scotch|Welsh|Greek|Roman|Latin|Chinese|Japanese|Turkish|Polish|Jewish|Christian|Christians|Catholic|Catholics|Protestant|Protestants|Hindu|Moslem|Oriental|European|Street|Road|Square|Avenue|London|Paris|Petersburg|Moscow|Rome|England|France|Germany|Russia|Italy|America|Spain|India|Europe)$/;

const PLACE = /\s(?:Church|Street|Road|Lane|Square|Avenue|Bridge|Castle|Abbey|Cathedral|Chapel|Club|Hotel|Inn|Station|College|University|School|Company|Society|Bank|Palace|Theatre|Hospital|Island|River|Sea|Ocean|Mountains?|Valley|County|City|Garden|Gardens|Park|House|Hall|Court|Prospect|Place|Terrace|Office|Government|Act|Bible|Testament)$/; // Drury Lane

/** "the girl" for "a girl", "The girl" and "this girl"; "his mother" stays his, but "her mother" and "the mother" are the same kind of person. */
const roleName = (s) => s.toLowerCase().replace(/\s+/g, ' ').replace(/^(?:an?|this|that) /, 'the ');
const reWomen = new RegExp(`(?:^|\\s)(?:${WOMEN})$`);
const reMen = new RegExp(`(?:^|\\s)(?:${MEN})$`);
const roleGender = (n) => (reWomen.test(n) ? 'f' : reMen.test(n) ? 'm' : '?');

/**
 * Every place in the paragraphs that names somebody: [{ row, part, a, b, name, kind }], kind being 'name', 'role' ("the
 * girl"), 'he', 'she' or 'I' (these three in the narration only). rows: [{ parts: [{ kind: 'n' | 'q', text }] }].
 */
function placesOf(rows, known) {
  const out = [];
  const small = new Set(); // words the text also writes without a capital
  for (const r of rows) for (const p of r.parts) for (const m of p.text.match(/(?<!\p{L})\p{Ll}{3,}/gu) || []) small.add(m);
  rows.forEach((r, row) => r.parts.forEach(({ kind, text }, part) => {
    const taken = [];
    const free = (a, b) => !taken.some(([x, y]) => a < y && b > x);
    for (const m of text.matchAll(reNames)) {
      let a = m.index;
      let s = m[1];
      const first = SENTENCE_START.test(text.slice(Math.max(0, m.index - 6), m.index));
      // "Then Jane", "But Mr. Darcy", "I Miss Bates", "Occasionally Miss Abbott": the name without the word before it
      for (;;) {
        const [w, word] = /^(\S+)\s+/.exec(s) || [];
        if (!w || reTitle.test(s) || /^the$/i.test(word) || !(NOT_NAMES.has(word) || /^[IOA]$/.test(word) || reTitle.test(s.slice(w.length)))) break;
        a += w.length;
        s = s.slice(w.length);
      }
      s = s.replace(/[’']s$/, '').replace(/(?<=\S\s*)\sI$/, ''); // the Catholic Church I dare say you have seen
      const name = normalizeName(s);
      const single = !/\s/.test(s);
      const opens = first && a === m.index;
      if (!name || /^\S$|[’'](?:ll|m|ve|d|re|t)$/.test(name.split(' ')[0]) || NOT_A_PERSON.test(name.replace(/^the /, ''))) continue;
      if (single && (NOT_NAMES.has(name) || (opens && small.has(name.toLowerCase())))) continue;
      if (!single && !reTitle.test(name) && PLACE.test(name) && !knownFirstName(name.split(' ')[0])) continue;
      const role = /^the /.test(name) && new RegExp(`(?:${MEN}|${WOMEN})$`, 'i').test(name); // the Englishman
      out.push({ row, part, a, b: a + s.length, name: role ? roleName(name) : name, kind: role ? 'role' : 'name', first: opens });
      taken.push([a, a + s.length]);
    }
    for (const m of text.matchAll(reRole)) {
      const b = m.index + m[1].length;
      if (!free(m.index, b)) continue;
      out.push({ row, part, a: m.index, b, name: roleName(m[1]), kind: 'role' });
      taken.push([m.index, b]);
    }
    if (kind === 'n') {
      for (const m of text.matchAll(rePronoun)) {
        const b = m.index + m[0].length;
        const w = m[0].toLowerCase();
        if (free(m.index, b)) out.push({ row, part, a: m.index, b, name: '', kind: w[0] === 'h' && w !== 'her' && w !== 'herself' ? 'he' : w[0] === 's' || w[0] === 'h' ? 'she' : 'I' });
      }
    }
  }));
  // a word that only ever opens a sentence ("Probably", "Anyway") is a capital letter, not a name, and "Suddenly Philip" is
  // Philip
  const inside = new Set(out.filter((x) => x.kind === 'name' && !x.first).map((x) => x.name));
  for (const x of out) {
    const [w, word] = /^(\S+)\s+/.exec(x.name) || [];
    if (!w || x.kind !== 'name' || !x.first || inside.has(x.name) || !small.has(word.toLowerCase()) || reTitle.test(x.name) || knownFirstName(word)) continue;
    x.a = x.b - (x.name.length - w.length);
    x.name = x.name.slice(w.length);
    x.first = false;
  }
  const words = new Set(out.filter((x) => x.kind === 'name' && (!x.first || /\s/.test(x.name))).flatMap((x) => x.name.split(' ')));
  // "the Westons" are a family
  const surnames = new Set(out.filter((x) => x.kind === 'name' && (reTitle.test(x.name) || /^[^t]\S*\s/.test(x.name))).map((x) => x.name.split(' ').pop()));
  const family = (n) => { const m = /^the (\S+?)(es|s)?$/.exec(n); return !!m && (surnames.has(m[1]) || surnames.has(`${m[1]}${m[2] === 'es' ? 'e' : ''}`)); };
  return out.filter((x) => x.kind !== 'name' || (/\s/.test(x.name) ? !family(x.name) : words.has(x.name) || known.has(x.name) || knownFirstName(x.name)))
    .sort((x, y) => x.row - y.row || x.part - y.part || x.a - y.a);
}

const bare = (n) => n.replace(reTitle, '').replace(/^the /, '');
const LIKE = { Monsieur: 'Mr', Herr: 'Mr', Signor: 'Mr', Señor: 'Mr', Madame: 'Mrs', Madam: 'Mrs', Mme: 'Mrs', Signora: 'Mrs', Señora: 'Mrs', Frau: 'Mrs', Mlle: 'Miss', Ms: '', Doctor: 'Dr', Prof: 'Professor', Capt: 'Captain', Col: 'Colonel', Rev: 'Reverend' };
const title = (n) => { const t = (reTitle.exec(n)?.[0] || '').replace(/[.\s]/g, ''); return LIKE[t] ?? t; };

/**
 * Which names are one person's: "Marfa" is "Marfa Petrovna", "Philip" and "Mr. Herriton" are "Philip Herriton". Names
 * that could be two people's stay apart. counts: name -> how often it stands in the text. known: the characters the
 * book already has ({ name: { g, n } }), whose names win, also when this passage only has the short form.
 * Returns name -> the one to use. (What the rules rest on: the 28 novels of the Project Dialogism Novel Corpus. A
 * surname alone is a man there 781 times and a woman 17 times where both have it; "Mrs. X" is not "Anna X" in 23 of
 * 25 places that also have a "Miss X", and is in 35 of 50 that don't; two titles are two people in 120 of 124 pairs.)
 */
export function sameNames(counts, known = {}) {
  const met = Object.keys(known).filter((n) => !n.startsWith('#') && !isRole(n) && !counts.has(n));
  const often = (n) => counts.get(n) || 0;
  const names = [...counts.keys(), ...met].sort((a, b) => b.split(' ').length - a.split(' ').length || often(b) - often(a));
  const words = new Map(names.map((n) => [n, bare(n).split(/ |-(?:the-)?/)])); // Winnie-the-Pooh is Pooh
  const gender = (n) => (known[n]?.g === 'm' || known[n]?.g === 'f' ? known[n].g : genderOf(n));
  const clash = (a, b) => {
    const x = title(a);
    const y = title(b);
    if (x && y && x !== y) return true;
    const g = gender(a);
    const h = gender(b);
    return g !== '?' && h !== '?' && g !== h;
  };
  const longer = new Map();
  for (const x of names) {
    const w = words.get(x);
    let fits = names.filter((y) => y !== x && w.every((k) => words.get(y).includes(k)) && !clash(x, y) && (words.get(y).length > w.length || (words.get(y).length === w.length && title(y) && !title(x))));
    // a surname alone is the man: "Hall" is Mr. Hall, not his wife or his daughter
    if (w.length === 1 && !title(x) && !knownFirstName(x)) {
      const has = fits.filter((y) => words.get(y).at(-1) === x);
      const man = has.some((y) => gender(y) === 'm');
      fits = fits.filter((y) => !has.includes(y) || (man ? gender(y) !== 'f' : title(y) !== 'Mrs'));
    }
    // the longest names it is part of: one person's only when they agree
    const tops = [...new Set(fits.map(bare))].filter((b, i, all) => !all.some((c) => c !== b && b.split(' ').every((k) => c.split(' ').includes(k))));
    if (tops.length === 1) longer.set(x, fits.find((y) => bare(y) === tops[0]));
    else if (!tops.length && counts.has(`the ${x}`)) longer.set(x, `the ${x}`); // Professor
  }
  // Grandmother, Grandmamma and Granny
  for (const kin of [GRANDMOTHER, GRANDFATHER]) {
    const [one, ...others] = names.filter((n) => kin.test(n) && !longer.has(n)).sort((a, b) => often(b) - often(a));
    for (const n of others) longer.set(n, one);
  }
  const root = (n) => { for (let i = 0; longer.has(n) && i < 6; i++) n = longer.get(n); return n; };
  const groups = new Map();
  for (const n of names) { const r = root(n); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(n); }
  const use = new Map();
  for (const [r, group] of groups) {
    // nobody is both Mrs. MacNab and Miss MacNab: Maggie MacNab is the daughter, and her mother somebody else
    const g = gender(r) === '?' ? guessGender(r.split(' ')[0]) : gender(r);
    const rank = (n) => (n === r ? 0 : gender(n) !== '?' && gender(n) !== g ? 3 : title(n) === 'Mrs' || title(n) === 'Lady' ? 2 : 1);
    let rest = group.sort((a, b) => rank(a) - rank(b) || often(b) - often(a));
    while (rest.length) {
      const one = [];
      const other = [];
      for (const n of rest) (one.some((k) => clash(k, n)) ? other : one).push(n);
      const has = one.filter((n) => known[n]);
      const best = (has.length ? has : one).sort((a, b) => (known[b]?.n || 0) - (known[a]?.n || 0) || often(b) - often(a))[0];
      for (const n of one) if (counts.has(n)) use.set(n, best);
      rest = other;
    }
  }
  return use;
}

// ---- the passages for the model ---------------------------------------------------------------------------------------

/**
 * What the model is asked about a stretch of the book. segs: its pieces in reading order, as analyzePage cuts them:
 * { kind: 'n' | 'q', text, page, para, how }; cast: the characters the book has so far; from, to: the pieces of speech
 * to ask about (all of them otherwise; the rest is there to be read). Returns null when nobody speaks, or
 *   { segs: [the pieces of speech asked about], people: [{ n: name, g: 'm' | 'f' | '' when the name doesn't say, d: a
 *       guess then, r: 1 for "the girl", 2 for "his mother" }], turns: [for each piece, the number of the speech it is
 *     part of], windows: [{ k: the passage's own key, t: text, q: [[first word, end, piece]], m: [[first word, end,
 *       person | -1 he | -2 she]] }] }.
 * Words in t have a space after each and "\n\n" before each paragraph but the first.
 */
export function whoRequest(segs, cast = {}, { from = 0, to = Infinity, singles = false, window = WINDOW, around = AROUND } = {}) {
  // paragraphs, with the ones a page end cut in two put together again
  const rows = [];
  let last = null;
  segs.forEach((s, i) => {
    const key = `${s.page}:${s.para}`;
    if (last?.key !== key) {
      const cut = last && last.page !== s.page && goesOn(last.text, s.text);
      if (!cut) rows.push({ parts: [] });
      last = { key, page: s.page, text: '' };
    }
    rows[rows.length - 1].parts.push({ kind: s.kind, text: s.text, i, how: s.how });
    last.text = s.text;
  });

  // speech: which pieces are one person's without a word between them (a speech of several paragraphs)
  let turn = -1;
  let open = false;
  const speech = []; // the pieces of speech, in order: { i, row, part, turn }
  rows.forEach((r, row) => {
    let fresh = true; // the paragraph's first piece of speech
    r.parts.forEach((p, part) => {
      if (p.kind !== 'q' || p.how === 'quoted') { open = false; return; }
      if (!open && fresh) turn++;
      speech.push({ i: p.i, row, part, turn });
      fresh = false;
      open = !/[”"’»]\s*$/.test(p.text);
    });
  });
  const asked = speech.filter((x) => x.i >= from && x.i < to);
  if (!asked.length) return null;

  // everyone
  const places = placesOf(rows, new Set(Object.keys(cast)));
  const counts = new Map();
  for (const x of places) if (x.kind === 'name') counts.set(x.name, (counts.get(x.name) || 0) + 1);
  const same = sameNames(counts, cast);
  const people = [];
  const number = new Map();
  const person = (n, g, r) => {
    if (!number.has(n)) number.set(n, people.push({ n, g: g === '?' ? '' : g, d: g === '?' ? guessGender(n) : g, r }) - 1);
    return number.get(n);
  };
  const told = places.filter((x) => x.kind === 'I').length >= 8; // somebody tells the story: "I said"
  for (const x of places) {
    if (x.kind === 'he') x.who = -1;
    else if (x.kind === 'she') x.who = -2;
    else if (x.kind === 'I') x.who = told ? person(NARRATOR, '', 0) : null;
    else if (x.kind === 'role') x.who = person(x.name, roleGender(x.name), /^the /.test(x.name) ? 1 : 2);
    else { const n = same.get(x.name); x.who = person(n, cast[n]?.g === 'm' || cast[n]?.g === 'f' ? cast[n].g : genderOf(n), 0); }
  }

  // the words, without the middle of long speeches
  const flow = []; // { w, row, part, a, b }
  const at = new Map(); // "row:part" -> its words' places in the flow
  const long = new Map(); // speech -> its words
  rows.forEach((r, row) => r.parts.forEach((p, part) => {
    const ws = wordsOf(p.text, { speech: p.kind === 'q', singles });
    const t = speech.find((x) => x.row === row && x.part === part)?.turn;
    r.parts[part].words = ws;
    if (t !== undefined) { if (!long.has(t)) long.set(t, 0); for (const w of ws) w.k = long.get(t) + ws.indexOf(w); long.set(t, long.get(t) + ws.length); }
    p.turn = t;
  }));
  rows.forEach((r, row) => r.parts.forEach((p, part) => {
    const n = long.get(p.turn) || 0;
    const start = flow.length;
    for (const w of p.words) if (n <= HEAD + TAIL + 40 || w.k < HEAD || w.k >= n - TAIL) flow.push({ w: w.w, row, part, a: w.a, b: w.b });
    at.set(`${row}:${part}`, [start, flow.length]);
  }));
  const span = (row, part, a, b) => {
    const [i, j] = at.get(`${row}:${part}`);
    let x = i;
    while (x < j && flow[x].b <= a) x++;
    let y = x;
    while (y < j && flow[y].a < b) y++;
    return y > x ? [x, y] : null;
  };
  for (const x of places) x.span = span(x.row, x.part, x.a, x.b);
  const pieces = asked.map((x) => ({ ...x, span: at.get(`${x.row}:${x.part}`) }));

  // windows over the words: each piece is asked about in the one that shows most of what is around it
  const n = flow.length;
  const ends = (k) => k >= n || flow[k].row !== flow[k - 1].row || /^(?:[.!?]|\.{3})$/.test(flow[k - 1].w);
  const need = pieces.filter((x) => x.span[1] > x.span[0]);
  if (!need.length) return null;
  const wins = [];
  let i = Math.max(0, need[0].span[0] - around);
  while (i > 0 && !ends(i)) i--;
  const stop = Math.min(n, need[need.length - 1].span[1] + around);
  for (;;) {
    let j = Math.min(n, i + window);
    if (n - j < around / 2) j = n;
    while (j < n && !ends(j)) j++;
    wins.push({ i, j, q: [] });
    if (j >= stop) break;
    let k = Math.max(i + 1, j - around);
    while (k < j - 1 && !ends(k)) k++;
    i = k;
  }
  pieces.forEach((x, k) => {
    if (x.span[1] <= x.span[0]) return; // in the middle of a long speech: it is said by whoever begins it
    const room = (w) => (x.span[0] < w.i || x.span[0] >= w.j ? -1 : Math.min(w.i === 0 ? 1e9 : x.span[0] - w.i, w.j === n ? 1e9 : w.j - x.span[0]));
    const w = wins.reduce((a, b) => (room(b) > room(a) ? b : a));
    if (room(w) >= 0) w.q.push([x.span[0] - w.i, Math.min(x.span[1], w.j) - w.i, k]);
  });
  const windows = wins.filter((w) => w.q.length).map((w) => {
    let t = '';
    for (let k = w.i; k < w.j; k++) t += (k > w.i && flow[k].row !== flow[k - 1].row ? '\n\n' : '') + flow[k].w + ' ';
    const x = { t, q: w.q, m: places.filter((x) => x.who != null && x.span && x.span[0] >= w.i && x.span[1] <= w.j).map((x) => [x.span[0] - w.i, x.span[1] - w.i, x.who]) };
    return { k: keyOf(JSON.stringify(x)), ...x };
  });
  return { segs: pieces.map((x) => segs[x.i]), people, turns: pieces.map((x) => x.turn), windows };
}

// (two of them side by side: a chapter's answers are kept on the phone under these)
function keyOf(s) {
  let a = 2166136261;
  let b = 5381;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 16777619);
    b = (Math.imul(b, 33) + c) | 0;
  }
  return (a >>> 0).toString(36) + (b >>> 0).toString(36);
}

/** Puts what the AI decided ({ who, p, g }: see bookden_who_decide) into the pieces of speech it was asked about. */
export function applyWho({ segs, people }, decision) {
  let named = 0;
  segs.forEach((s, i) => {
    const w = decision.who[i];
    if (!(w >= 0)) return;
    s.speaker = people[w].n;
    s.g = decision.g[w] || null;
    s.how = 'ai';
    named++;
  });
  return named;
}

/** Whether a paragraph at the top of a page is the rest of the one that ended the page before. */
function goesOn(before, after) {
  if (/^\s*\p{Ll}/u.test(after)) return true;
  // “… said,” / “Mr.” / “Burne-” (a word, a name or a sentence is cut in two)
  if (/(?:,|(?:^|\s)\p{Ll}[\p{L}’'-]*|\p{L}[-\u2010]|(?:^|\s)(?:Mr|Mrs|Ms|Dr|St|Mme|Mlle|Messrs)\.)\s*$/u.test(before)) return true;
  return !/[.!?…:;”"’»)\]—–-]\s*$/.test(before) && !/^\s*[“"‘«„]/.test(after);
}
