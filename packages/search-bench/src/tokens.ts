// Language independent tokens: dictionary words from the platform, and character n-grams in place of a stemmer.
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;
const GRAM = 4;

// Words of a text. A segment of a script written without spaces also gives its character bigrams.
export function words(lang: string): (text: string) => string[] {
  const segmenter = new Intl.Segmenter(lang, { granularity: 'word' });
  return (text) => [...segmenter.segment(text.normalize('NFKC').toLowerCase())]
    .filter((part) => part.isWordLike)
    .flatMap(({ segment }) => {
      if (!UNSPACED.test(segment)) return [segment];
      const chars = [...segment];
      return [segment, ...chars.slice(1).map((char, i) => chars[i] + char)];
    });
}

// Character 4-grams of a word longer than 4 letters, so that inflected forms of a word partly match.
export function grams(word: string): string[] {
  const chars = [...word];
  if (chars.length <= GRAM || UNSPACED.test(word)) return [];
  return chars.slice(GRAM - 1).map((_, i) => chars.slice(i, i + GRAM).join(''));
}
