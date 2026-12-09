// ============================================
// SIEGE — Explainable Risk Output
// ============================================
// Turns a RiskResult into the sentence shown at the top of
// the reviewer dashboard. Every claim in the sentence maps to
// a row in the breakdown, so a reviewer can check it.
// ============================================

import type { RiskLevel } from './scorer';
import { riskLevel } from './scorer';

/** The fields of a breakdown row the explanation uses (v2 and v3 rows both have them). */
interface ExplainableRow {
  label: string;
  count: number;
  attributedRisk: number;
  evidence: string;
  /** v3: false for degraded evidence that is shown but not scored. */
  scored?: boolean;
}

const LEVEL_LABEL: Record<RiskLevel, string> = {
  clean: 'Clean',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  critical: 'Critical',
};

/**
 * Generate a human-readable explanation of a risk score.
 *
 * @example
 * explainRisk(72.4, breakdown)
 * // "72.4% risk (High). Main factors: Phone in view +38.1 (1 event),
 * //  Left the exam tab +21.0 (4 events). Candidate had a phone visible ..."
 */
export function explainRisk(totalRisk: number, breakdown: ExplainableRow[], degradedReasons: string[] = []): string {
  const head = `${totalRisk}% risk (${LEVEL_LABEL[riskLevel(totalRisk)]}).`;
  const degraded = degradedReasons.length ? ` Evidence quality: degraded (${degradedReasons.join('; ')}); review the session, do not rely on the score alone.` : '';
  const items = breakdown.filter((b) => b.count > 0);
  if (items.length === 0) return `${head} No suspicious events were recorded.${degraded}`;

  const scored = items.filter((b) => b.scored !== false);
  const top = (scored.length ? scored : items)
    .slice(0, 3)
    .map((b) => `${b.label} +${b.attributedRisk} (${b.count} event${b.count === 1 ? '' : 's'})`)
    .join(', ');
  const detail = items.map((b) => b.evidence).join(' ');
  return `${head} Main factors: ${top}. ${detail}${degraded}`;
}
