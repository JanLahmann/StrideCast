// Finds videos by a title fragment Jan says ("Partymix 74", "the 1000 calories one"), for
// the remote control (control.js). A classic script: loaded with importScripts by the
// service worker, and with node:vm by the tests.

// Lower case, without accents and punctuation; "1,000" and "1.000" become "1000".
function normalizeTitle(text) {
  return String(text ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/(\d)[.,'’](?=\d{3}(?!\d))/g, '$1')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// The indexes of the titles that match the fragment, by the first rule that finds any:
// whole words, any part of the title, the same ignoring spaces ("partymix" for "Party Mix"),
// and last every number of the fragment as a number in the title ("Partymix 74" finds
// "Party Mix Nr. 74").
function matchTitles(titles, fragment) {
  const query = normalizeTitle(fragment);
  if (!query) return [];
  const normalized = titles.map(normalizeTitle);
  const squeeze = (text) => text.replaceAll(' ', '');
  const numbers = query.match(/\d+/g) ?? [];
  const rules = [
    (title) => ` ${title} `.includes(` ${query} `),
    (title) => title.includes(query),
    (title) => squeeze(title).includes(squeeze(query)),
    (title) => numbers.length > 0 && numbers.every((n) => title.split(' ').includes(n)),
  ];
  for (const rule of rules) {
    const found = normalized.flatMap((title, i) => (rule(title) ? [i] : []));
    if (found.length) return found;
  }
  return [];
}
