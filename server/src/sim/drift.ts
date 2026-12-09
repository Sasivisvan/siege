// ============================================
// SIEGE — Value-by-value drift check for eval results
// ============================================
// `npm run eval:risk` compares every deterministic number it
// produces with docs/results/expected/risk_eval_expected.json
// and fails on any difference, so the published numbers can
// only change together with a reviewed change to that file.
// ============================================

export type Flat = Map<string, unknown>;

/** Flatten nested objects / arrays into `a.b[2].c` -> leaf value. */
export function flatten(value: unknown, prefix = '', out: Flat = new Map()): Flat {
  if (Array.isArray(value)) {
    if (value.length === 0) out.set(prefix, '[]');
    value.forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
  } else if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value as Record<string, unknown>);
    if (keys.length === 0) out.set(prefix, '{}');
    for (const k of keys) flatten((value as Record<string, unknown>)[k], prefix ? `${prefix}.${k}` : k, out);
  } else {
    out.set(prefix, value);
  }
  return out;
}

export interface Drift {
  path: string;
  expected: unknown;
  actual: unknown;
}

/** Every path whose value differs, is missing, or is new. Exact comparison. */
export function compareExpected(actual: unknown, expected: unknown): Drift[] {
  const a = flatten(actual);
  const e = flatten(expected);
  const drifts: Drift[] = [];
  for (const [path, ev] of e) {
    if (!a.has(path)) drifts.push({ path, expected: ev, actual: '<missing>' });
    else if (!Object.is(a.get(path), ev)) drifts.push({ path, expected: ev, actual: a.get(path) });
  }
  for (const [path, av] of a) if (!e.has(path)) drifts.push({ path, expected: '<missing>', actual: av });
  return drifts;
}

/** JSON with arrays of numbers kept on one line, so the expected file stays readable. */
export function stringifyCompact(value: unknown): string {
  return (
    JSON.stringify(value, null, 2).replace(/\[\s+([-\d.,\s]+?)\s+\]/g, (_, body: string) => `[${body.split(/,\s*/).join(', ')}]`) + '\n'
  );
}
