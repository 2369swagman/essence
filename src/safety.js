// Two checks on what people write: crisis language, and contact details.

const SELF = '(myself|himself|herself|themselves|themself|yourself|ourselves|my ?self)';

// Deliberately broad. A false alarm costs a delay; a miss could cost far more.
// Apostrophes are removed before matching, so "don't" is written "dont".
const CRISIS = [
  /\bsuicid\w*/, /\bsewer ?slid\w*/, /\bkms\b/, /\bunaliv\w*/,
  new RegExp(`\\b(kill|hang|shoot|drown|hurt|harm|cut|burn|starv|poison|stab|injur|punish)(e|s|ed|ing|ting|t)? ${SELF}\\b`),
  new RegExp(`\\b(hung|shot|killin|hurtin) ${SELF}\\b`),
  /\bself ?(harm|injur|mutilat|destruct|hurt)\w*/,
  /\b(end|ending|ended|take|taking|took|taken) (it all|(my|his|her|their|your|ones|our) (own )?li(fe|ves))\b/,
  /\b(want|wants|wanted|wanting|wanna|ready|rather|wish|wished|wishing|hope|hoping|plan|planning|going|gonna|like|better|deserve|should|try|trying|tried) (\w+ ){0,3}(die|dying|dead)\b/,
  /\b(dont|do not|didnt|did not|never|no longer|not) (\w+ )?(want|wanting|wanna) (to )?(be here|exist|wake up|be alive|live|be around|go on|keep going|keep living)\b/,
  /\bcant (go on|keep (going|living)|live like this|live anymore)\b/,
  /\b(no|any|a|the|what|whats) (\w+ )?(reason|point|will) (to|in|of|for) (me )?(live|living|go on|going on|being alive|being here|exist|existing)\b/,
  /\bworth living\b/,
  /\bbetter off (without me|dead|if i)/,
  /\b(tired|sick|done|exhausted) (of|with) (living|being alive|life|existing)\b/,
  /\b(never|not|dont|didnt|wouldnt) (\w+ ){0,2}wak(e|ing) up\b/,
  /\b(disappear|gone|vanish|sleep) forever\b/,
  /\boverdos\w*/, /\bod(ed|ing)\b/,
  /\b(goodbye|farewell) (letter|note)s?\b/, /\b(final|last) goodbyes?\b/,
  /\b(slit|slitting|cut|cutting) (my|her|his|their) (\w+ )?(wrists?|arms?|legs?|thighs?|skin)\b/,
  /\b(started|start|back to|been|stop|stopped|relapsed|urge to|again) (\w+ )?cut(ting)?( again)?$/,
  /\bcutting again\b/,
  /\bjump(ed|ing)? (off|from) (a|the) (\w+ )?(bridge|building|roof|balcony|cliff)\b/,
];

function plain(text) {
  return text.normalize('NFKD')
    .replace(/[\u0300-\u036f\u200b-\u200f\u2060\ufeff\u00ad]/g, '')
    .toLowerCase().replace(/['’‘`´]/g, '');
}
const wordsOnly = (t) => t.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function crisisMatch(text) {
  const base = plain(text);
  const unmasked = base.replace(/[013457@$!*]/g, (c) =>
    ({ 0: 'o', 1: 'i', 3: 'e', 4: 'a', 5: 's', 7: 't', '@': 'a', $: 's', '!': 'i', '*': 'i' })[c]);
  // "s u i c i d e" and "s.u.i.c.i.d.e" become one word
  const joined = wordsOnly(base).replace(/\b(\p{L}) (?=\p{L}\b)/gu, '$1');
  // Check sentence by sentence as well, for patterns tied to a sentence's end.
  const forms = [wordsOnly(base), wordsOnly(unmasked), joined, ...base.split(/[.!?\n]+/).map(wordsOnly)];
  for (const form of forms) {
    for (const re of CRISIS) {
      const m = form.match(re);
      if (m) return m[0];
    }
  }
  return null;
}

const CONTACT = [
  ['an email address', /[\w.+-]+\s*(@|\(at\)|\[at\])\s*[\w-]+\s*(\.|\(dot\)|\[dot\])\s*[a-z]{2,}/i],
  ['a phone number', /(?<!\d)(\+?\d{1,3}[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/],
  ['a web link', /\b(https?:\/\/|www\.)\S+|\b[\w-]+\.(com|net|org|me|co|io|gg|link|ee)\b/i],
  ['a social media handle', /(^|[\s(:,])@[a-z0-9_.]{2,}/i],
];
export function contactMatch(text) {
  for (const [label, re] of CONTACT) if (re.test(text)) return label;
  return null;
}

export const countWords = (text) => (text.trim().match(/\S+/g) || []).length;
