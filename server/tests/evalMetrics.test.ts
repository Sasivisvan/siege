import { auc, aucPairwise, bootstrapAuc, wilson, quantile } from '../src/sim/metrics.js';
import { makeRng } from '../src/sim/scenarios.js';
import { compareExpected, flatten, stringifyCompact } from '../src/sim/drift.js';

describe('auc', () => {
  it('matches the pairwise definition, including ties', () => {
    const rng = makeRng(1);
    for (let trial = 0; trial < 20; trial++) {
      // coarse values so ties are common
      const pos = Array.from({ length: 1 + rng.int(0, 40) }, () => rng.int(0, 10));
      const neg = Array.from({ length: 1 + rng.int(0, 40) }, () => rng.int(0, 10));
      expect(auc(pos, neg)).toBeCloseTo(aucPairwise(pos, neg), 12);
    }
  });

  it('is 1 for perfect separation, 0 for reversed, 0.5 for all ties', () => {
    expect(auc([5, 6], [1, 2])).toBe(1);
    expect(auc([1, 2], [5, 6])).toBe(0);
    expect(auc([3, 3], [3, 3, 3])).toBe(0.5);
  });
});

describe('bootstrapAuc', () => {
  const rng = makeRng(2);
  const pos = Array.from({ length: 60 }, () => rng.range(0.3, 1));
  const neg = Array.from({ length: 50 }, () => rng.range(0, 0.7));
  const pos2 = pos.map((x) => x + rng.range(-0.3, 0.3));
  const neg2 = neg.map((x) => x + rng.range(-0.3, 0.3));

  it('is deterministic for a seed and brackets the point estimate', () => {
    const a = bootstrapAuc([pos, pos2], [neg, neg2], { resamples: 300, seed: 9 });
    const b = bootstrapAuc([pos, pos2], [neg, neg2], { resamples: 300, seed: 9 });
    expect(a.perScorer).toEqual(b.perScorer);
    expect(a.diff01).toEqual(b.diff01);
    expect(a.diff(0, 1)).toEqual(a.diff01);
    expect(a.diff(1, 0).auc).toBeCloseTo(-a.diff01!.auc, 12);
    for (const c of a.perScorer) {
      expect(c.lo).toBeLessThanOrEqual(c.auc);
      expect(c.hi).toBeGreaterThanOrEqual(c.auc);
      expect(c.hi - c.lo).toBeGreaterThan(0);
    }
    expect(a.perScorer[0].auc).toBeCloseTo(aucPairwise(pos, neg), 12);
    expect(a.diff01!.auc).toBeCloseTo(a.perScorer[0].auc - a.perScorer[1].auc, 12);
  });

  it('gives a degenerate interval when separation is perfect', () => {
    const r = bootstrapAuc([[10, 11, 12]], [[1, 2, 3]], { resamples: 100 });
    expect(r.perScorer[0]).toEqual({ auc: 1, lo: 1, hi: 1 });
    expect(r.diff01).toBeNull();
  });
});

describe('wilson / quantile', () => {
  it('wilson interval contains the proportion and stays in [0, 1]', () => {
    const w = wilson(3, 90);
    expect(w.lo).toBeGreaterThan(0);
    expect(w.lo).toBeLessThan(3 / 90);
    expect(w.hi).toBeGreaterThan(3 / 90);
    expect(wilson(0, 10).lo).toBeCloseTo(0, 12);
    expect(wilson(10, 10).hi).toBeCloseTo(1, 12);
  });

  it('quantile uses the lower nearest rank', () => {
    expect(quantile([4, 1, 3, 2], 0.5)).toBe(3);
    expect(quantile([4, 1, 3, 2], 0.99)).toBe(4);
  });
});

describe('drift check', () => {
  const expected = { a: { auc: 0.563, ci95: [0.512, 0.616] }, rows: { x: { v2: [1, 2.5] } } };

  it('passes on identical values', () => {
    expect(compareExpected(JSON.parse(JSON.stringify(expected)), expected)).toEqual([]);
  });

  it('reports every changed, missing and new value by path', () => {
    const actual = { a: { auc: 0.564, ci95: [0.512] }, rows: { x: { v2: [1, 2.5] }, y: 3 } };
    const d = compareExpected(actual, expected);
    expect(d).toEqual(
      expect.arrayContaining([
        { path: 'a.auc', expected: 0.563, actual: 0.564 },
        { path: 'a.ci95[1]', expected: 0.616, actual: '<missing>' },
        { path: 'rows.y', expected: '<missing>', actual: 3 },
      ])
    );
    expect(d).toHaveLength(3);
  });

  it('flattens nested arrays and survives a compact round trip', () => {
    expect([...flatten({ s: { v: [3, 4] } }).keys()]).toEqual(['s.v[0]', 's.v[1]']);
    const text = stringifyCompact(expected);
    expect(text).toContain('[0.512, 0.616]');
    expect(compareExpected(JSON.parse(text), expected)).toEqual([]);
  });
});
