// Who says each line of a story, so the natural voice can give every character a voice of their own.
//
// A page's paragraphs are cut into narration and speech (the words in quotation marks). Each piece of
// speech gets its speaker from the words around it ("said Elizabeth", "he replied", "Jane cried, …"),
// from the conversation it is part of (when two people talk, lines without a name take turns) and from
// the characters met so far. That is a first guess, for phones without the AI that reads whole passages and works out
// who speaks (who.js), and until it has answered. castVoices() then gives each character a voice.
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
  'whimpered', 'blurted', 'thundered', 'squeaked', 'panted', 'remonstrated', 'cried out', 'called out', 'went on', 'wrote',
];
const VERB = `(?:${VERBS.map((v) => v.replace(' ', '\\s+')).join('|')})`;

const TITLES_M = ['Mr', 'Sir', 'Lord', 'Captain', 'Capt', 'Colonel', 'Col', 'Major', 'General', 'Sergeant', 'Father', 'Uncle', 'King', 'Prince', 'Duke', 'Count', 'Baron', 'Master', 'Brother', 'Monsieur', 'Herr', 'Señor', 'Signor', 'Lieutenant', 'Admiral', 'Reverend', 'Rev'];
const TITLES_F = ['Mrs', 'Ms', 'Miss', 'Lady', 'Madam', 'Madame', 'Mme', 'Mlle', 'Mother', 'Aunt', 'Queen', 'Princess', 'Duchess', 'Countess', 'Baroness', 'Sister', 'Mistress', 'Dame', 'Señora', 'Signora', 'Frau'];
const TITLES_X = ['Dr', 'Doctor', 'Professor', 'Prof', 'Saint', 'St', 'Judge', 'Officer', 'Nurse'];
const TITLE = `(?:${[...TITLES_M, ...TITLES_F, ...TITLES_X].join('|')})\\.?`;
// a capitalised word: Elizabeth, Éponine, MacNab, O’Brien, Smith-Jones, Winnie-the-Pooh (not SHOUTED words)
const CAP = "[A-ZÀ-ÖØ-Þ](?:[a-zà-ÿ]|['’][A-ZÀ-ÖØ-Þ]?[a-zà-ÿ])*(?:[A-Z][a-zà-ÿ]+)*(?:-(?:the-|de-|la-)?[A-ZÀ-ÖØ-Þ][a-zà-ÿ]+)?(?![A-Za-zÀ-ÖØ-öø-ÿ])";
const INITIALS = '(?:(?:[A-HJ-Z]\\.\\s*){1,4})';
const OF = '(?:(?:de|du|von|van|der|la|le|della|di|del)\\s+){1,2}'; // Catherine de Bourgh
// a name: "Elizabeth", "Mr. Bennet", "Sir William Lucas", "Mr. E. W. B. Childers", "the Hatter", "the March Hare"
export const NAME = `(?:${TITLE}\\s+(?:${INITIALS})?(?:${OF})?${CAP}(?:\\s+(?:${OF})?${CAP}){0,2}|(?:the|The)\\s+${CAP}(?:\\s+${CAP})?|(?:${INITIALS})?${CAP}(?:\\s+(?:${INITIALS}|${OF})?${CAP}){0,2})`;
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

export const NOT_NAMES = new Set(('The A An And But Then When Oh Yes No Well Now It He She They We You This That These Those There Here What Why How Who ' +
  'Where If So As At In On To For With By Of Not Do Does Did Is Was Were My Your His Her Our Their Its Ah Alas Indeed Pray ' +
  'Chapter CHAPTER Volume Book Part Monday Tuesday Wednesday Thursday Friday Saturday Sunday January February March April ' +
  'May June July August September October November December God Heaven Heavens Lord Christmas Easter Nay Aye Ay Sure ' +
  'Perhaps Certainly Hush Come Go Look Let Dear Good Very Nothing Everything Everybody Nobody Somebody Someone Anyone Upon ' +
  'After Before Again Still Only Even Yet All Some Any Each Every Both Either Neither One Two Three Four Five Six Seven Eight ' +
  'Nine Ten First Second Last Mr Mrs Miss Sir Madam Thank Thanks Please Hello Goodbye Farewell Hurrah Bravo Why Quite Just ' +
  'Never Always Often Soon Later Today Tomorrow Yesterday Tonight Mamma Papa Mama').split(' '));

// Common given names, to guess whether a character is a man or a woman.
const FIRST_M = new Set(('adam adrian afanasy ahab akim alan albert alec alexander alexandr alexei alexey alfred algernon alistair allan ' +
  'allen alphonse alyosha ambrose amos anatole anatoly andre andrei andrew andrey andryusha andré angus anthony ' +
  'antoine anton antonio archibald archie aristide arkady armand arnold arthur auguste augustus austin barnaby barney ' +
  'barry bartholomew basil ben benedict benjamin bernard bert bertie bill bingley bob boris borya brian bruce bruno ' +
  'byron caleb calvin carl carlos cecil cedric charles chester christopher clarence claude clement clifford clive ' +
  'colin collins conrad constantine cornelius cuthbert cyril cyrus damian daniel danila darcy darren dave david denis ' +
  'dennis derek desmond dick diego dmitri dmitry dominic donald dorian douglas duncan dwight ebenezer eddie edgar ' +
  'edmund edward edwin egbert eli elias elijah emil emile enoch enrico eric erik ernest eugene eustace evan evgeny ' +
  'ezra fedya felix ferdinand fergus fernando filipp fitzwilliam floyd foma francis francois frank franz françois fred ' +
  'freddie freddy frederic frederick friedrich fritz fyodor gabriel ganya gareth gary gaston gatsby gavin gavrila ' +
  'geoffrey george georges gerald gerard gerasim gideon gilbert giles gino giovanni giuseppe godfrey gordon graham ' +
  'greg gregory grisha gustav gustave hamish hans harold harry harvey heathcliff hector heinrich henri henry herbert ' +
  'herman hermann hindley hiram horace horatio howard hubert huck hugh humphrey ian ignatius igor ilya ilyusha ippolit ' +
  'isaac isaiah ishmael isidore ivan jack jacob jacques jake james jason jasper jeff jeffrey jeremiah jeremy jerome ' +
  'jerry jesse jim jimmy joachim joe joel johann johannes john johnny jonah jonas jonathan joseph joshua josiah juan ' +
  'jude jules julian julius justin karl keith ken kenneth kevin kirila kirill klaus kolya konrad konstantin kostya ' +
  'kurt kuzma lancelot larry laurence lawrence leo leon leonard leopold leroy lev levi lewis linton lionel louis luca ' +
  'lucas lucian lucien ludwig luigi luka luke lukyan luther lyov magwitch makar maksim malcolm manuel marcel marcus ' +
  'mario marius mark martin marvin matthew matvey maurice max maxim maximilian mervyn michael michel miguel mihail ' +
  'mikhail mikolka milton misha mitya mohammed mordecai mortimer moses murray nathan nathaniel ned neil neville ' +
  'newland nicholas nick nigel nikita nikodim nikolai nikolay nikolka noah norman oleg oliver oscar osip oswald otto ' +
  'owen pablo parfyon pasha patrick paul pavel pedro percival percy perry pete peter petrushka petya phil philip ' +
  'philippe pierre piers pip platon porfiry prokofy pyotr queequeg quentin ralph ramon randolph raphael raymond reggie ' +
  'reginald reuben rex richard robert rochester roderick rodion rodney rodya roger roland rolf romeo ronald ronnie ' +
  'ronny rory ross rowland roy rudolf rudolph rufus rupert ruslan russell sam samuel savva sebastian semyon senya ' +
  'septimus sergei sergey seryozha seth sherlock silas simeon simon solomon st.john stanislaus stanley starbuck stefan ' +
  'stepan stephen steve steven stiva stuart stubb styopa sylvester ted terence thaddeus theo theodore theophilus ' +
  'thomas tihon tikhon tim timofey timothy tobias toby todd tolya tom tommy tony tristan trofim ulrich ulysses uriah ' +
  'vanka vanya vasily vassily vasya vernon victor vincent virgil vladimir volodya vsevolod wallace walt walter warren ' +
  'watson wayne wesley wickham wilbur wilfred wilfrid wilhelm william willie willy winston wolfgang yakov yegor ' +
  'yevgeny zachariah zachary zahar émile').split(' '));
const FIRST_F = new Set(('abigail ada adela adelaide adele adeline agatha aglaya agnes agrafena akulina alexandra alice alison althea alyona ' +
  'amalia amanda amelia amy anastasia andrea anfisa angela angelica angelina anisya anita ann anna annabel annabella ' +
  'anne annette annie antoinette antonia antonida arabella ariadne arina astrid augusta aurelia avdotya barbara ' +
  'beatrice beatrix becky belinda bella bernadette bernice bertha bess bessie beth betsy blanche brenda bridget brigid ' +
  'camilla candace carla carmen carol carole caroline carrie cassandra catherine cathy cecilia cecily celeste ' +
  'celestine celia charlotte chloe christina christine cicely cindy claire clara clarissa claudia clementine constance ' +
  'consuelo cora cordelia corinne cornelia cynthia daisy daphne darya dasha deborah deirdre delia delilah della denise ' +
  'diana dinah dolly dolores donna dora dorcas doreen doris dorothea dorothy dounia dulcie dunechka dunya edie edith ' +
  'edna edwina effie eileen ekaterina elaine eleanor eleanora elena elfrida elinor elise eliza elizabeth ella ellen ' +
  'elsa elsie elvira emilia emily emma emmeline enid erica ernestine esmeralda estella estelle esther ethel etta ' +
  'eugenia eugenie eulalia eunice euphemia eva evangeline evdokia evelina evie fannie fanny fedosya felicia fenya ' +
  'feodosia fetinya fiona flora florence flossie frances francesca freda frederica frieda gabriella gabrielle galina ' +
  'genevieve georgia georgiana georgina geraldine germaine gertrude gina gisela gladys glafira glasha glenda gloria ' +
  'grace greta gretchen griselda grushenka guinevere gwen gwendolen gwendolyn hannah harriet hattie hedwig heidi helen ' +
  'helena helene helga henrietta hermia hermione hester hetty hilda hildegarde honoria hortense hélène ida imogen ines ' +
  'inez ingrid irene irina iris irma isabel isabella isabelle jacqueline jane janet janey janice janie jeanne jeannie ' +
  'jemima jennifer jenny jessica jessie jill jo joan joanna jordan josephine joyce juanita judith judy julia julie ' +
  'juliet juliette justina justine kapitolina karen kate katenka katerina katharine katherine kathleen kathryn kathy ' +
  'katie katya kitty ksenia laetitia lana larissa laura lavinia leah leila lena leonora leticia letitia lettice lettie ' +
  'libby lida lila lilian lilla lillian lily linda lisa lise liza lizaveta lizzie lizzy lois lola loretta lorna ' +
  'lorraine lottie louisa louise lucia lucile lucille lucinda lucretia lucy ludmila luise luiza lulu lydia lyuba ' +
  'lyubov lyudmila mabel madeleine madeline madge magdalen magdalena maggie maisie mamie mandy marcella marcia marfa ' +
  'margaret margarita margery margot marguerite maria marian marianna marianne marie marietta marilla marilyn marina ' +
  'marjorie marta martha mary marya masha mashenka mathilda matilda matrona matryona maud maude maureen mavis maxine ' +
  'meg melanie melissa mercedes mildred millicent millie mimi mina minerva minna minnie miranda miriam moira molly ' +
  'mona monica muriel myra myrtle nadezhda nadia nadine nadya nance nancy nanette naomi nastasya nastenka nastya ' +
  'natalia natalie natalya natasha nell nellie nelly netta nicole nina nora noreen norma octavia odette oksana olenka ' +
  'olga olivia olya olympia ophelia pamela patricia patsy patty paula paulina pauline peggy pelageya penelope petra ' +
  'philippa phoebe phyllis polenka polina polly polya portia praskovya priscilla pulcheria rachel raissa ramona ' +
  'rebecca rhoda rita roberta robina rosa rosalie rosalind rosamond rosamund rosanna rose rosemary rosie rowena roxana ' +
  'roxanne ruth sabina sabrina sadie safie sallie sally salome samantha sandra sarah selina seraphina serena sheila ' +
  'shirley sibyl sidonie silvia simone sissy sofya sonechka sonia sonya sophia sophie sophy stella stepanida stephanie ' +
  'sue susan susanna susannah susie suzanne suzette svetlana sybil sylvia tabitha tamara tania tanya tatiana tatyana ' +
  'teresa tess tessa thelma theodora theodosia theresa therese thomasina tilda tilly trudy una ursula ustinya valerie ' +
  'vanessa varvara varya vera verena veronica victoria virginia vivien wanda wendy wilhelmina winifred yekaterina ' +
  'yelena yolanda yulia yvette yvonne zelda zenobia zina zinaida zoe zoya').split(' '));

const reNameish = new RegExp(`^${NAME}$`);
/** Someone who has no name here: "the girl", "his mother". */
export const isRole = (name) => /^(?:the|his|her|their|my|our|your) [a-z]/.test(name || '');
export const knownFirstName = (name) => FIRST_M.has(name.toLowerCase()) || FIRST_F.has(name.toLowerCase());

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
  if (t.some((w) => DAUGHTER_OF.test(w))) return 'f';
  if (TITLES_X.includes(t[0])) t.shift();
  const first = t[0]?.toLowerCase();
  if (FIRST_F.has(first) || GRANDMOTHER.test(first)) return 'f';
  if (FIRST_M.has(first) || GRANDFATHER.test(first)) return 'm';
  if (t.slice(1).some((w) => SON_OF.test(w))) return 'm';
  return '?';
}

// Russian novels call people by their first name and their father's: Sofya Semyonovna, Pyotr Petrovitch, Nikodim Fomitch
const DAUGHTER_OF = /(?:[oe]vna|it?chna)$/i;
const SON_OF = /(?:[oe]v[iy]ch|itch|(?:Il[iy]|Kuzm|Fom|Luk|Nikit|Ivan|Pavl|Stepan|Mikhal|Vass?il|Andre|Nikola|Serge)[iy]ch)$/i;
export const GRANDMOTHER = /^gran(?:d(?:mother|mam?ma|ma)|n(?:y|ie))?$/i;
export const GRANDFATHER = /^gra(?:nd(?:father|papa|pappa|pa|d?ad)|mps)$/i;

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
  // In ‘single-quote’ books the closing mark is also the apostrophe: don’t, the servants’ hall, goin’ home, give ’em up. A
  // closing one nearly always has the sentence's own mark before it. Right after a letter it is an apostrophe when such a
  // closing one follows before anything else opens; where none does, it closes a few words (the ‘duke’), and in a long
  // speech that goes on in the next paragraph it is an apostrophe if the word before it can have one.
  const word = (i) => /[\p{L}\p{N}]/u.test(text[i] || '');
  const closesAt = (i) => {
    if (!word(i - 1)) return !(word(i + 1) && /[\s([{‘“—–-]/.test(text[i - 1] || ' '));
    if (word(i + 1)) return false;
    for (let j = i + 1; j < text.length; j++) {
      if (text[j] === '‘' && opensAfter(j)) return true;
      if (text[j] === '’' && /[.,!?;:…—–”"»)-]/.test(text[j - 1]) && !word(j + 1)) return false;
    }
    if (!/^’\s+\p{L}/u.test(text.slice(i, i + 20))) return true;
    const long = (open && !start) || text.slice(start, i).split(/\s+/).length > 8;
    return !(long && /(?:[sxz]|in|(?:^|[^\p{L}])\p{L}{1,3})$/iu.test(text.slice(Math.max(0, i - 12), i)));
  };
  const isCloseAt = (i) => {
    const c = text[i];
    return singles ? c === '’' && closesAt(i) : c === '”' || c === '»' || c === '"';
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

/**
 * Words in quotation marks that nobody says: a nickname, a title, a word being talked about (they called him the “Duke”).
 * Speech opens its paragraph, or comes after a comma, a colon, a dash or the end of a sentence.
 */
export function onlyQuoted(parts, i) {
  const raw = parts[i].text.trim();
  const before = parts[i - 1]?.kind === 'n' ? parts[i - 1].text : '';
  const after = parts[i + 1]?.kind === 'n' ? parts[i + 1].text : '';
  if (!before.trim() || !/[”"’»]$/.test(raw) || /[,:;)—–-]\s*$|[.!?…]["”’)]*\s*$/.test(before)) return false;
  const words = raw.replace(/^[“"‘«„]\s*/, '').replace(/\s*[”"’»]$/, '');
  const n = words.split(/\s+/).length;
  // “… the ‘duke,’ as they called him”: a comma or a full stop inside the marks that belongs to the sentence around them
  if (/[.,]$/.test(words)) return n <= 3 && /^[a-z]/.test(words) && /^\s*(?:[a-z,;]|$)/.test(after);
  return n <= 8 && !/[!?…—–-]$/.test(words);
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
    cut: false, // and in the middle of a sentence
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

export const reTitle = new RegExp(`^${TITLE}\\s+`);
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
  for (const [index, raw] of paragraphs.entries()) {
    const text = raw || '';
    const para = ctx.paraIndex++;
    // Speech that runs on opens its next paragraph with a quotation mark again (or the paragraph was cut in two, by the
    // end of a page for one). Otherwise a closing mark is missing: the narration after it isn't speech.
    // (Unless it has one of its own: the rest of a speech after the verses in it.)
    const startsOpen = ctx.open && (index === 0 || ctx.cut || /^\s*(?:[“"‘«„]|[a-z])/.test(text) || (ctx.singles ? /^[^“"‘«„]*[.!?,;…—–-]’(?!\p{L})/u : /^[^“"‘«„]*[.!?,;…—–-][”"»]/).test(text));
    const { parts, open } = splitParts(text, { open: startsOpen, singles: ctx.singles });
    const lead = parts[0]?.kind === 'n' ? parts[0].text : ''; // narration before the first quotation
    const mere = new Set(parts.keys()); // words in quotation marks that nobody says
    for (const i of parts.keys()) if (parts[i].kind !== 'q' || !onlyQuoted(parts, i)) mere.delete(i);
    const found = new Map(); // part index -> { speaker, how, g }
    let prevQ = null; // the speaker of the paragraph's last quotation so far
    let prevQi = -1;
    const spokenTo = new Set(parts.filter((p) => p.kind === 'q').map((p) => addressee(p.text, ctx)).filter(Boolean));
    let to = spokenTo.size ? [...spokenTo][0] : null;
    parts.forEach((part, i) => {
      if (part.kind !== 'q' || mere.has(i)) return;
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
      if (mere.has(i)) segs.push({ text: part.text, kind: 'q', para, speaker: NARRATOR, how: 'quoted', g: null, q: qn++ });
      else if (part.kind === 'q') segs.push({ text: part.text, kind: 'q', para, q: qn++, ...found.get(i) });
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
    ctx.cut = open && !/[.!?…:;—–-]["”’»)]*\s*$/.test(text);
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
 * The voices characters are given, men's and women's, in the order they are given: the narrator's accent first, the best
 * first; the narrator's own voice is the narrator's alone. { m: [ids], f: [ids] }
 */
export function pools(narrator) {
  const nv = voiceById(narrator);
  const order = (g) => [
    ...VOICES.filter((v) => v.g === g && v.accent === nv.accent && v.id !== nv.id),
    ...VOICES.filter((v) => v.g === g && v.accent !== nv.accent),
  ].map((v) => v.id);
  return { m: order('m'), f: order('f') };
}

/**
 * Gives characters a voice. cast: the book's characters { name: { g, n, v? } } (n: how much they say, v: a voice already
 * given, kept so a character always sounds the same). narrator: the narrator's voice id. names: the ones who need one
 * (everybody). Characters who say most are cast first; when every voice is somebody's, the next one shares with whoever
 * says least. Returns the cast with v set.
 */
export function castVoices(cast, narrator, names = Object.keys(cast)) {
  const from = pools(narrator);
  const used = new Map(); // voice -> how much is said with it
  const say = (v, c) => used.set(v, (used.get(v) || 0) + 1 + (c.n || 0));
  for (const c of Object.values(cast)) if (c.v != null) say(c.v, c);
  const without = names.filter((n) => cast[n].v == null).sort((a, b) => (cast[b].n || 0) - (cast[a].n || 0));
  for (const name of without) {
    const c = cast[name];
    const pool = from[voiceGender(c) || guessGender(name)];
    c.v = pool.find((v) => !used.has(v)) ?? pool.reduce((a, b) => (used.get(b) < used.get(a) ? b : a));
    say(c.v, c);
  }
  return cast;
}

/** A voice for someone without a name ("the girl"): from the other end of the list, one not taken yet by another. */
export function namelessVoice(narrator, g, taken) {
  const pool = pools(narrator)[g].reverse();
  return pool.find((v) => !taken.has(v)) ?? pool[0];
}

/** A man's or a woman's voice for a character: from the name, from the AI (ag), or from the narration (learnGenders). */
export const voiceGender = (c) => [c?.g, c?.ag, c?.lg].find((g) => g === 'm' || g === 'f') || null;

// Until the narration says, a character whose name doesn't tell gets a man's voice (most unnamed "the X"
// characters and bare surnames in fiction are men), unless the name looks like a woman's (Maria, Juliette, Christine).
export const guessGender = (name) => (/^(?:(?:Dr|Doctor|Prof|Professor)\.? )?\p{Lu}\p{Ll}{2,}(?:a|ette|elle|ine|een)(?: |$)/u.test(name) ? 'f' : 'm');

/** The voice for a line nobody could put a name to: a man's or a woman's if that is known. No main character has it. */
export const unknownVoice = (narrator, g) => namelessVoice(narrator, g === 'm' || g === 'f' ? g : voiceById(narrator).g === 'f' ? 'm' : 'f', new Set());
