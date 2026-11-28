// The pure parts of the hands-free voice mode (listener/listen.mjs): find the wake word in
// an utterance, and turn the assistant's answer into a short sentence to speak.

// What the speech recognizer makes of "Stride" (German and English). STRIDECAST_WAKE_ALIASES
// adds more.
export const WAKE_ALIASES = ['streit', 'strait', 'straight', 'strayed', 'stryde', 'streid', 'strite', 'streik', 'strid'];

// Words that may come before the wake word ("Hey Stride, …").
const LEAD_INS = new Set(['hey', 'hei', 'he', 'hallo', 'ok', 'okay', 'oh', 'na']);

// Cyrillic look-alikes the recognizer sometimes mixes in ("Strайд").
const CYRILLIC = { а: 'a', в: 'v', д: 'd', е: 'e', и: 'i', й: 'i', к: 'k', о: 'o', р: 'r', с: 's', т: 't', у: 'u', х: 'h' };

export function normalizeWord(word) {
  return String(word ?? '')
    .toLowerCase()
    .replace(/[а-яё]/g, (c) => CYRILLIC[c] ?? c)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

// Levenshtein distance, for near misses of one letter ("strude").
function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

// The wake words, normalized: the word itself and its aliases.
export function wakeWords(word = 'Stride', aliases = WAKE_ALIASES) {
  return [...new Set([word, ...aliases].map(normalizeWord).filter(Boolean))];
}

function isWake(word, words) {
  const w = normalizeWord(word);
  return w.length >= 4 && words.some((wake) => w === wake || (wake.length >= 5 && distance(w, wake) <= 1));
}

// {wake: false} when the utterance doesn't start with the wake word (after a lead-in such as
// "hey"); else {wake: true, command} with the rest of it (may be empty: Jan paused after the
// wake word).
export function wakeCommand(text, words = wakeWords()) {
  const tokens = String(text ?? '').trim().split(/\s+/).filter(Boolean);
  let i = 0;
  while (i < tokens.length && LEAD_INS.has(normalizeWord(tokens[i]))) i++;
  if (i >= tokens.length || !isWake(tokens[i], words)) return { wake: false };
  const command = tokens.slice(i + 1).join(' ').replace(/^[\s,.:;!?-]+/, '').trim();
  return { wake: true, command };
}

// The sentence to speak for an /api/ask answer: its say (a tool's own sentence, e.g. the mail
// reply) or its reply. Commands that only report "✓ tool: args" are confirmed with "Okay".
export function speech(answer) {
  if (!answer?.ok) return `Das hat nicht geklappt. ${shorten(String(answer?.error ?? answer?.reply ?? ''))}`.trim();
  if (answer.reply === '?') return 'Das habe ich nicht verstanden.'; // no tool, no words
  const parts = String(answer.say ?? answer.reply ?? '').split(' · ').filter((part) => part && !part.startsWith('✓'));
  return parts.length ? parts.join(' ') : 'Okay.';
}

function shorten(text, max = 120) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}
