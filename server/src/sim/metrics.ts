// ============================================
// SIEGE — Evaluation metrics for the risk score
// ============================================
// Dependency-free and deterministic (seeded bootstrap), so
// every number in docs/results can be reproduced exactly.
// ============================================

import { makeRng } from './scenarios.js';

export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);

/** Lower-nearest-rank quantile, as used by the original eval. */
export const quantile = (xs: number[], q: number) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

/**
 * ROC AUC = P(score of a random positive > score of a random negative), ties count 1/2.
 * Mann-Whitney U with mid-ranks: O((n+m) log(n+m)).
 */
export function auc(pos: number[], neg: number[]): number {
  if (!pos.length || !neg.length) return NaN;
  const all = [...pos.map((v) => ({ v, p: 1 })), ...neg.map((v) => ({ v, p: 0 }))].sort((a, b) => a.v - b.v);
  let rankSumPos = 0;
  for (let i = 0; i < all.length; ) {
    let j = i;
    while (j + 1 < all.length && all[j + 1].v === all[i].v) j++;
    const midRank = (i + j) / 2 + 1; // ranks are 1-based
    for (let k = i; k <= j; k++) if (all[k].p) rankSumPos += midRank;
    i = j + 1;
  }
  return (rankSumPos - (pos.length * (pos.length + 1)) / 2) / (pos.length * neg.length);
}

/** Pairwise definition of AUC; O(n*m). Used by the tests to check `auc`. */
export function aucPairwise(pos: number[], neg: number[]): number {
  let wins = 0;
  for (const p of pos) for (const n of neg) wins += p > n ? 1 : p === n ? 0.5 : 0;
  return wins / (pos.length * neg.length);
}

export interface BootstrapOptions {
  resamples?: number;
  seed?: number;
  /** Two-sided level, default 0.95. */
  level?: number;
}

export interface AucCi {
  auc: number;
  lo: number;
  hi: number;
}

/**
 * Stratified percentile bootstrap for AUC: positives and negatives are
 * resampled with replacement separately (group sizes stay fixed).
 *
 * `scorers` are several scores for the SAME sessions (e.g. v2 and v1); each
 * resample uses the same indices for all of them, so the difference between
 * two scorers gets a paired interval too.
 */
export function bootstrapAuc(
  pos: number[][],
  neg: number[][],
  opts: BootstrapOptions = {}
): { perScorer: AucCi[]; diff01: AucCi | null; diff: (i: number, j: number) => AucCi } {
  const B = opts.resamples ?? 2000;
  const level = opts.level ?? 0.95;
  const rng = makeRng(opts.seed ?? 12345);
  const nP = pos[0].length;
  const nN = neg[0].length;
  const samples: number[][] = pos.map(() => []);
  const ip = new Array<number>(nP);
  const iN = new Array<number>(nN);
  for (let b = 0; b < B; b++) {
    for (let i = 0; i < nP; i++) ip[i] = Math.floor(rng.next() * nP);
    for (let i = 0; i < nN; i++) iN[i] = Math.floor(rng.next() * nN);
    const a = pos.map((p, s) => auc(ip.map((i) => p[i]), iN.map((i) => neg[s][i])));
    a.forEach((v, s) => samples[s].push(v));
  }
  const lo = (1 - level) / 2;
  const ci = (xs: number[], point: number): AucCi => ({ auc: point, lo: quantile(xs, lo), hi: quantile(xs, 1 - lo) });
  const points = pos.map((p, s) => auc(p, neg[s]));
  // Paired differences: the same resample indices for every scorer.
  const diff = (i: number, j: number): AucCi => ci(samples[i].map((x, b) => x - samples[j][b]), points[i] - points[j]);
  return {
    perScorer: samples.map((xs, s) => ci(xs, points[s])),
    diff01: pos.length >= 2 ? diff(0, 1) : null,
    diff,
  };
}

/** Wilson score interval for a proportion k/n (95% by default). */
export function wilson(k: number, n: number, z = 1.959964): { lo: number; hi: number } {
  if (n === 0) return { lo: NaN, hi: NaN };
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = p + (z * z) / (2 * n);
  const r = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return { lo: (c - r) / d, hi: (c + r) / d };
}

export const round = (x: number, digits: number) => {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
};
