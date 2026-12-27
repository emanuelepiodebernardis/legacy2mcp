# search-bench

**Question:** which site search finds the right page when visitors ask in their own language?

**Answer:** on the mean over languages, `words+grams` (this project: BM25 on words plus character 4-grams) is
first on both datasets. It is not first in every language, and its index is the largest of the word-based ones.

| System | XQuAD top1 / top5 | MLQA top1 / top5 | index, MB (XQuAD / MLQA) |
| --- | --- | --- | --- |
| **`words+grams`** | **92.5 / 98.9** | **52.8 / 69.7** | 0.86 / 13.54 |
| `aiconnect-pr1154` | 89.5 / 96.8 | 51.0 / 67.0 | 0.70 / 11.84 |
| `words` | 88.8 / 96.3 | 49.7 / 66.0 | 0.55 / 9.01 |
| `aiconnect-main` | 76.2 / 82.9 | 43.5 / 57.2 | 0.73 / 12.14 |
| `minisearch` | 74.4 / 81.8 | 34.5 / 48.4 | 0.68 / 11.36 |

Percent of questions whose paragraph is first / in the first five, mean over 12 languages (XQuAD) and 7
(MLQA). `words+grams` minus `aiconnect-pr1154`, top1 points with 95% interval: **+3.0 [+2.1, +4.1]** on XQuAD,
**+1.8 [+1.4, +2.1]** on MLQA.

- Without the grams, `words` is behind `aiconnect-pr1154` on both.
- XQuAD: English and Hindi, Thai, Spanish and Chinese are not decided (the interval includes zero).
- MLQA: `words+grams` is **behind in Chinese**; English and Hindi are not decided.
- MLQA top1 is much lower for every system: thousands of pages instead of 240.

## Systems and data

| System | What it is |
| --- | --- |
| `aiconnect-main` | `siteIndex.mjs` of [AI Connect](https://github.com/tensorpass/aiconnect) at `f45c26b` |
| `aiconnect-pr1154` | the same file from open pull request #1154, at `ab6ab5b` |
| `minisearch` | [MiniSearch](https://github.com/lucaong/minisearch) with its defaults |
| `words` | BM25 over words from `Intl.Segmenter`, plus character bigrams for Han, Kana and Thai |
| `words+grams` | `words`, plus a second BM25 field of character 4-grams of long words, weighted 0.25 |

That AI Connect search fails on Chinese, Japanese and Thai was already reported in issue #1150 and is fixed in
open pull request #1154. We did not find it.

| Data | Pages and questions | Licence |
| --- | --- | --- |
| [XQuAD](https://github.com/google-deepmind/xquad) at `7d30520` | 240 paragraphs, 1190 translated questions per language (ar, de, el, en, es, hi, ro, ru, th, tr, vi, zh); test split: 578 | CC-BY-SA 4.0 |
| [MLQA](https://github.com/facebookresearch/MLQA) V1, test files | 4053 to 9916 paragraphs and 4517 to 11590 questions per language (ar, de, en, es, hi, vi, zh) | CC-BY-SA 3.0 |

Each paragraph is one page. Outside English, an MLQA question was translated from one written on the English
paragraph, and the page to find is the Wikipedia text of that language, which may differ from it. Neither
dataset has Italian. Data and AI Connect files are downloaded at run time into `.cache/` and used only if their
SHA-256 matches. None of their text is in this repository.

## Run

Node 26 or newer, after installing the workspace.

```sh
node packages/search-bench/src/main.ts                       # XQuAD, test split
node packages/search-bench/src/main.ts --data mlqa           # or mlqa-titles; 76 MB download, about a quarter hour
node packages/search-bench/src/main.ts --lang en,zh --split all --json out.json
node packages/search-bench/src/main.ts --tune                # gram weights, XQuAD dev split
node packages/search-bench/src/variants.ts                   # smaller indexes, XQuAD dev split
node packages/search-bench/src/audit.ts                      # checks on the AI Connect comparison
node --test "packages/search-bench/**/*.test.ts"
```

## Method

- XQuAD is split by article: even articles are `dev`, odd ones `test`. All pages are always indexed.
- The gram weight was chosen on XQuAD `dev` (mean top1 for weights 0, 0.1, 0.25, 0.5, 1: 85.5, 89.0, 90.0,
  90.0, 89.2); 0.25 and 0.5 tie, the smaller is kept. Nothing was chosen on MLQA.
- Intervals are paired bootstraps (2000 resamples, seeded) that resample whole articles, since questions about
  one article are correlated. An article keeps its questions in all languages together. In the mean over
  languages each language weighs the same. No correction for comparing several languages.
- A page that is not returned counts as a miss; equal scores keep the order of the pages, in every system.

## Results by language

Top1 in percent. Run of 2026-12-27, Node 26.13.1, saved in `results/2026-12-27.json` and
`results/2026-12-27-mlqa.json`, with top5, MRR@10 and empty results.

| lang | XQuAD pr1154 | XQuAD words+grams | difference [95%] | MLQA pr1154 | MLQA words+grams | difference [95%] |
| --- | --- | --- | --- | --- | --- | --- |
| ar | 84.6 | 89.6 | +5.0 [+2.9, +7.3] | 38.4 | 42.6 | +4.1 [+3.2, +5.0] |
| de | 89.1 | 93.9 | +4.8 [+2.1, +7.7] | 45.8 | 48.1 | +2.3 [+1.2, +3.4] |
| el | 87.5 | 90.7 | +3.1 [+0.7, +6.6] | | | |
| en | 94.5 | 93.8 | -0.7 [-2.7, +1.2] | 62.9 | 62.8 | -0.1 [-0.8, +0.5] |
| es | 92.9 | 94.1 | +1.2 [-0.7, +3.3] | 55.4 | 56.7 | +1.3 [+0.4, +2.2] |
| hi | 91.9 | 91.9 | 0.0 [-1.7, +1.7] | 47.2 | 46.3 | -0.9 [-1.9, +0.3] |
| ro | 89.1 | 93.4 | +4.3 [+2.2, +6.6] | | | |
| ru | 82.5 | 91.2 | +8.7 [+5.6, +12.0] | | | |
| th | 93.6 | 93.6 | 0.0 [-1.8, +2.0] | | | |
| tr | 85.6 | 90.0 | +4.3 [+1.7, +7.0] | | | |
| vi | 89.1 | 93.8 | +4.7 [+2.8, +7.0] | 49.4 | 56.3 | +6.8 [+5.7, +8.0] |
| zh | 93.9 | 94.5 | +0.5 [-0.5, +1.8] | 57.9 | 56.8 | -1.1 [-1.8, -0.4] |
| mean | 89.5 | 92.5 | +3.0 [+2.1, +4.1] | 51.0 | 52.8 | +1.8 [+1.4, +2.1] |

`aiconnect-main` returns nothing for most Chinese and Thai questions.

## Is the comparison with AI Connect fair?

- **Titles.** Pages have no titles in the runs above (XQuAD keeps them in English), while AI Connect weighs
  titles. With MLQA titles (`--data mlqa-titles`, `results/2026-12-27-mlqa-titles.json`) the mean top1 is 54.2
  for `words+grams` and 52.1 for `aiconnect-pr1154`: +2.1 [+1.7, +2.5]; still behind in Chinese, -0.8 [-1.5, -0.1].
- **Result limit.** The benchmark asks AI Connect for 40 passages; its MCP tool returns 5 by default and at most
  8. On XQuAD test, top1 and top5 are the same with 40, 8 and 5.
- **Passages.** AI Connect cuts long paragraphs (300 of 2880 XQuAD pages). Ranking those same passages,
  `words+grams` gets 92.7: +3.2 [+2.4, +4.3] over `aiconnect-pr1154`.

The last two are in `results/2026-12-27-audit.json`. AI Connect expects a model to write the search query; here
it is the question as written.

## Smaller indexes

The grams make the index larger. Six variants and the rule to keep one (dev top1 and MRR@10 not lower, index 5%
smaller or more) were fixed before running them on XQuAD `dev` (`results/2026-12-27-variants-dev.json`).

| variant | dev top1 | dev MRR@10 | index, MB | kept |
| --- | --- | --- | --- | --- |
| `words+grams`, plain JSON | 90.0 | 0.934 | 0.924 | |
| grams of words of 6+ letters | 89.6 | 0.931 | 0.895 | no |
| grams of words of 7+ letters | 89.1 | 0.927 | 0.854 | no |
| no gram in over 50% of pages | 90.0 | 0.934 | 0.919 | no |
| no gram in over 20% of pages | 90.1 | 0.934 | 0.894 | no |
| gram presence only | 89.4 | 0.930 | 0.838 | no |
| delta-coded postings | 90.0 | 0.934 | 0.862 | yes |

Delta coding only changes how the index is written: rankings are identical. The same could be applied to the
other systems' indexes, so it says nothing about search. `words+grams` still has a larger index than
`aiconnect-pr1154`.

## Embeddings

Against [multilingual-e5-small](https://huggingface.co/Xenova/multilingual-e5-small) (quantised, CPU) on XQuAD
test, off by default. `hybrid` is reciprocal rank fusion (k = 60) of `words+grams` and `embeddings`.

| | words+grams | embeddings | hybrid |
| --- | --- | --- | --- |
| top1 / top5, mean of 12 languages | 92.5 / 98.9 | 90.3 / 98.0 | 93.6 / 99.4 |
| top1 difference from `words+grams` [95%] | | -2.3 [-3.6, -1.0] | +1.1 [+0.4, +1.8] |
| model download | none | 135 MB | 135 MB |
| time per query | 0.13 to 0.31 ms | 7.9 to 11.2 ms | the sum of the two |
| embedding the 240 pages | not needed | 22 to 34 s | 22 to 34 s |

```sh
npm install --no-save @huggingface/transformers@4.3.2         # about 479 MB, only for the next line
node packages/search-bench/src/main.ts --embeddings
```

Times were measured once per language on an Intel Core 7 150U laptop (12 logical processors, 16 GB), Windows 11.
Per-language figures and index sizes (measured before delta coding) are in `results/2026-12-27-embeddings.json`.
`embeddings` alone wins clearly in no language; `hybrid` beats `words+grams` clearly in English, Russian and
Turkish. The model is used as its card says (`query: ` and `passage: ` prefixes, mean pooling, normalised
vectors), pinned to revision `761b726dd34fb83930e26aab4e9ac3899aa1fa78`. It reads at most 512 tokens, which cuts
2 to 7 of the 240 paragraphs. Equal fusion scores go to the order of `words+grams`; with the other order `hybrid`
gets 93.3. Transformers.js is Apache-2.0 and the
[base model](https://huggingface.co/intfloat/multilingual-e5-small) MIT; the page of the ONNX conversion used
here names no licence of its own. Among the dependencies of the package, the `sharp` binaries include libvips
(LGPL-3.0-or-later). None of this is a dependency of the project.

## Limits

- The pages are Wikipedia paragraphs, not the pages of a shop, and have no headings.
- The query is the question as written. A model that calls a search tool may rewrite it.
- Each question has one known paragraph, though others may answer it too.
- XQuAD questions were written by people looking at the paragraph, which may favour matching words.
- The embedding comparison is one small model, run on XQuAD only.

## Credits

XQuAD: Artetxe, Ruder and Yogatama, 2020. MLQA: Lewis, Oğuz, Rinott, Riedel and Schwenk, 2020.
AI Connect is licensed under Apache-2.0.
