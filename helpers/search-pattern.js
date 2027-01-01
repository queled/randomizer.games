/**
 * The pattern a search looks for: "pokemon" finds "Pokémon", and the other way round.
 * The accents are put in the pattern rather than taken out of every text, so that it also
 * works in MongoDB. Mirrored in public/js/search.js (highlight): keep both in sync.
 */

// Latin letters only: in other scripts a mark makes another letter, put back by NFC
const withoutAccents = (text) => String(text || '').normalize('NFD')
  .replace(/([a-z])[\u0300-\u036f]+/gi, '$1').normalize('NFC');

// Letter → itself and its accented forms (Latin-1, Latin Extended and Vietnamese)
const LETTERS = {};
for (const [first, last] of [[0xc0, 0x24f], [0x1e00, 0x1eff]]) {
  for (let code = first; code <= last; code += 1) {
    const char = String.fromCharCode(code);
    const letter = withoutAccents(char).toLowerCase();
    if (/^[a-z]$/.test(letter)) LETTERS[letter] = (LETTERS[letter] || letter) + char;
  }
}

/** Source of a regular expression without group, to use with the "i" flag. */
function searchPattern(query) {
  return withoutAccents(query)
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // Then the accents written as separate characters. Actual characters: MongoDB refuses \u
    .replace(/[a-z]/gi, (char) => {
      const letter = char.toLowerCase();
      return `${LETTERS[letter] ? `[${LETTERS[letter]}]` : letter}[\u0300-\u036f]*`;
    });
}

module.exports = { withoutAccents, searchPattern };
