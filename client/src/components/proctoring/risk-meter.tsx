import { RISK_BANDS_V3 as RISK_BANDS } from '@ai/risk-engine/signalsV3';
import { riskLevelV3 as riskLevel } from '@ai/risk-engine/scorerV3';

type RiskMeterProps = {
  score: number;
};

// Same bands as the server's risk engine (ai/risk-engine/signalsV3.ts)
function getRiskColor(score: number): string {
  if (score >= RISK_BANDS.CRITICAL) return '#ff4d4d';
  if (score >= RISK_BANDS.HIGH) return '#ff9f43';
  if (score >= RISK_BANDS.MEDIUM) return '#ffd166';
  if (score >= RISK_BANDS.LOW) return '#a3a3a3';
  return '#4ade80';
}

function getRiskLabel(score: number): string {
  const level = riskLevel(score);
  return level.charAt(0).toUpperCase() + level.slice(1);
}

export function RiskMeter({ score }: RiskMeterProps) {
  const color = getRiskColor(score);
  const label = getRiskLabel(score);

  return (
    <article className="card meter">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <h3>Risk score</h3>
        <span style={{ color, fontWeight: 700, fontSize: '1.1rem' }}>
          {score}% · {label}
        </span>
      </div>
      <div className="meter-track">
        <span style={{
          width: `${Math.min(score, 100)}%`,
          background: `linear-gradient(90deg, ${color}, ${color}dd)`,
          transition: 'width 0.5s ease',
        }} />
      </div>
    </article>
  );
}
