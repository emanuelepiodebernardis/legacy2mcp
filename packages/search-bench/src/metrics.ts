// A rank is the 1-based position of the known page in the results, 0 if it is not there.
export type Scores = { top1: number; top5: number; mrr10: number; empty: number };

export function score(ranks: number[], empty: boolean[]): Scores {
  const mean = (values: number[]) => values.reduce((sum, value) => sum + value, 0) / (values.length || 1);
  return {
    top1: mean(ranks.map((rank) => Number(rank === 1))),
    top5: mean(ranks.map((rank) => Number(rank >= 1 && rank <= 5))),
    mrr10: mean(ranks.map((rank) => (rank >= 1 && rank <= 10 ? 1 / rank : 0))),
    empty: mean(empty.map(Number)),
  };
}

// mulberry32, a small seeded generator of numbers in [0, 1).
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Paired bootstrap of the top1 difference a - b. Whole articles are resampled, since the questions of one
// article are correlated. `ranksA[i]` and `ranksB[i]` belong to the same question, of article `articles[i]`.
// `weights` gives each question its share; by default all count the same.
export function bootstrap(ranksA: number[], ranksB: number[], articles: number[], weights?: number[],
  resamples = 2000, seed = 1) {
  const groups = new Map<number, { delta: number; n: number }>();
  articles.forEach((article, i) => {
    const group = groups.get(article) ?? { delta: 0, n: 0 };
    const weight = weights?.[i] ?? 1;
    group.delta += weight * (Number(ranksA[i] === 1) - Number(ranksB[i] === 1));
    group.n += weight;
    groups.set(article, group);
  });
  const list = [...groups.values()];
  const difference = (sample: typeof list) =>
    sample.reduce((sum, group) => sum + group.delta, 0) / sample.reduce((sum, group) => sum + group.n, 0);
  const next = random(seed);
  const samples = Array.from({ length: resamples }, () =>
    difference(list.map(() => list[Math.floor(next() * list.length)]!))).sort((a, b) => a - b);
  return {
    difference: difference(list),
    low: samples[Math.floor(0.025 * (resamples - 1))]!,
    high: samples[Math.ceil(0.975 * (resamples - 1))]!,
  };
}
