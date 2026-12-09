"use client";

// Session review: explainable risk breakdown, Safe Exam Browser status,
// event timeline, graded answers (with sandbox test results) and the
// reviewer's decision.

import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import { AppShell } from '@/components/ui/app-shell';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';

interface Factor {
  /** v3 signal id (unique per row). */
  signal?: string;
  eventType: string;
  label: string;
  category: string;
  count: number;
  durationSec: number | null;
  contributedRisk: number;
  maxRisk: number;
  attributedRisk: number;
  maxConfidence: number | null;
  evidence: string;
  hard: boolean;
  /** v3: false for degraded evidence (shown, not scored). */
  scored?: boolean;
}

interface EvidenceQuality {
  degraded: boolean;
  reasons: string[];
}

interface Detail {
  session: {
    id: string;
    candidateId: { name: string; email: string };
    status: string;
    startedAt: string;
    endedAt?: string;
    score?: number;
    maxScore?: number;
    isFlagged: boolean;
    seb: { mode: string; detected: boolean; verified: boolean; method?: string | null; version?: string };
    review: { decision: string; notes?: string; reviewedAt?: string; reviewerId?: { name: string } };
  };
  exam: { id: string; title: string; duration: number; seb: { mode: string } };
  risk: { totalRisk: number; level: string; flagged: boolean; explanation: string; breakdown: Factor[]; evidenceQuality?: EvidenceQuality };
  events: Array<{ id: string; eventType: string; timestamp: number; metadata: Record<string, unknown>; questionIndex?: number }>;
  questions: Array<{
    id: string;
    type: string;
    title: string;
    points: number;
    options?: string[];
    correctOption?: number;
    answer: null | {
      selectedOption?: number;
      code?: string;
      language?: string;
      score?: number;
      passedCount?: number;
      totalCount?: number;
      testResults?: Array<{ index: number; hidden: boolean; passed: boolean; status: string; durationMs: number }>;
      plagiarismScore?: number;
    };
  }>;
}

const LEVEL_COLOR: Record<string, string> = {
  clean: '#4ade80', low: '#a3a3a3', medium: '#ffd166', high: '#ff9f43', critical: '#ff4d4d',
};
const CATEGORY_COLOR: Record<string, string> = {
  vision: '#ff9f43', browser: '#60a5fa', behaviour: '#c084fc', environment: '#2dd4bf', integrity: '#ff4d4d', info: '#6b7280',
};
const EVENT_CATEGORY: Record<string, string> = {
  FACE_MISSING: 'vision', MULTIPLE_FACES: 'vision', HEAD_AWAY: 'vision', PHONE_DETECTED: 'vision', LIVENESS_FAIL: 'vision', CAMERA_UNAVAILABLE: 'vision',
  TAB_SWITCH: 'browser', FULLSCREEN_EXIT: 'browser', SHORTCUT_BLOCKED: 'browser', CONTEXT_MENU: 'browser', WINDOW_RESIZE: 'browser',
  COPY_PASTE: 'behaviour', KEYSTROKE_ANOMALY: 'behaviour',
  SEB_ABSENT: 'environment', MULTI_SCREEN: 'environment', SEB_VERIFIED: 'environment',
  HEARTBEAT_TIMEOUT: 'integrity', API_MANIPULATION: 'integrity', SEB_INVALID: 'integrity',
};

const clock = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export default function SessionReviewPage() {
  const { sessionId } = useParams<{ sessionId: string }>();
  const { user, isAuthenticated, isLoading } = useAuth();
  const [data, setData] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(() => {
    apiFetch<{ data: Detail }>(`/api/sessions/${sessionId}`)
      .then((res) => {
        setData(res.data);
        setNotes(res.data.session.review?.notes ?? '');
      })
      .catch((err) => setError(err.message));
  }, [sessionId]);

  useEffect(() => {
    if (isAuthenticated && user?.role !== 'candidate') load();
  }, [isAuthenticated, user, load]);

  async function decide(decision: 'cleared' | 'confirmed' | 'pending') {
    setSaving(true);
    try {
      await apiFetch(`/api/sessions/${sessionId}/review`, { method: 'PATCH', body: JSON.stringify({ decision, notes }) });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save');
    } finally {
      setSaving(false);
    }
  }

  async function setLock(lock: boolean) {
    try {
      await apiFetch(`/api/sessions/${sessionId}/lock`, { method: 'PATCH', body: JSON.stringify({ lock }) });
      load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed');
    }
  }

  if (isLoading || (!data && !error)) return <AppShell eyebrow="Integrity" title="Loading session..." description="" />;
  if (!data) return <AppShell eyebrow="Integrity" title="Could not load session" description={error} />;

  const { session, exam, risk, events, questions } = data;
  const start = new Date(session.startedAt).getTime();
  const end = session.endedAt ? new Date(session.endedAt).getTime() : Math.max(start + exam.duration * 60_000, ...events.map((e) => e.timestamp));
  const span = Math.max(1, end - start);
  const visibleEvents = events.filter((e) => e.eventType !== 'PERF_SAMPLE' && e.eventType !== 'HEARTBEAT');
  const perf = [...events].reverse().find((e) => e.eventType === 'PERF_SAMPLE')?.metadata as
    | { totalP50?: number; totalP95?: number; frames?: number; backend?: string }
    | undefined;

  return (
    <AppShell
      eyebrow={`Integrity review · ${exam.title}`}
      title={session.candidateId?.name ?? 'Candidate'}
      description={`${session.candidateId?.email ?? ''} · started ${new Date(session.startedAt).toLocaleString()} · ${session.status}`}
    >
      <div style={{ marginBottom: 16 }}>
        <a href="/dashboard/review" className="button outline">← Review queue</a>
      </div>
      {error && <div className="error-banner">{error}</div>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 16 }}>
        <article className="card" data-testid="risk-card">
          <div style={{ fontSize: '0.8rem', color: 'var(--muted)', textTransform: 'uppercase' }}>Risk score</div>
          <div style={{ fontSize: '2.6rem', fontWeight: 800, color: LEVEL_COLOR[risk.level] }}>{risk.totalRisk}%</div>
          <div>
            {risk.level}
            {session.isFlagged && <span className="badge danger" style={{ marginLeft: 8 }}>flagged for review</span>}
          </div>
        </article>
        <article className="card">
          <div style={{ fontSize: '0.8rem', color: 'var(--muted)', textTransform: 'uppercase' }}>Auto-graded score</div>
          <div style={{ fontSize: '2.6rem', fontWeight: 800 }}>{session.maxScore ? `${session.score}/${session.maxScore}` : '–'}</div>
          <div style={{ color: 'var(--muted)' }}>MCQ answer key + sandboxed hidden tests</div>
        </article>
        <article className="card" data-testid="seb-card">
          <div style={{ fontSize: '0.8rem', color: 'var(--muted)', textTransform: 'uppercase' }}>Safe Exam Browser</div>
          <div style={{ fontSize: '1.4rem', fontWeight: 700, marginTop: 8 }}>
            {exam.seb.mode === 'off' ? 'Not used' : session.seb?.verified ? 'Verified' : session.seb?.detected ? 'Keys invalid' : 'Not used'}
          </div>
          <div style={{ color: 'var(--muted)', fontSize: '0.85rem' }}>
            Exam policy: {exam.seb.mode}
            {session.seb?.verified && ` · via ${session.seb.method}${session.seb.version ? ` · SEB ${session.seb.version}` : ''}`}
          </div>
        </article>
        <article className="card">
          <div style={{ fontSize: '0.8rem', color: 'var(--muted)', textTransform: 'uppercase' }}>On-device vision</div>
          <div style={{ fontSize: '1.4rem', fontWeight: 700, marginTop: 8 }}>{perf?.totalP50 ? `${perf.totalP50} ms / frame` : 'no samples'}</div>
          <div style={{ color: 'var(--muted)', fontSize: '0.85rem' }}>
            {perf?.frames ? `p95 ${perf.totalP95} ms · ${perf.frames} frames · ${perf.backend}` : 'reported by the candidate browser'}
          </div>
        </article>
      </div>

      <article className="card stack" data-testid="risk-breakdown">
        <h3 style={{ margin: 0 }}>Why this score</h3>
        {risk.evidenceQuality?.degraded && (
          <div className="badge warning" data-testid="evidence-degraded" style={{ display: 'block', whiteSpace: 'normal', padding: '8px 10px' }}>
            Degraded evidence: {risk.evidenceQuality.reasons.join('; ')}. Camera evidence recorded in these conditions is listed below but not scored. Review the session yourself.
          </div>
        )}
        <p style={{ margin: 0 }}>{risk.explanation}</p>
        {risk.breakdown.length > 0 && (
          <div className="stack" style={{ gap: 10 }}>
            {risk.breakdown.map((f) => (
              <div key={f.signal ?? f.eventType} style={f.scored === false ? { opacity: 0.6 } : undefined}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.9rem' }}>
                  <span>
                    <span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: CATEGORY_COLOR[f.category], marginRight: 8 }} />
                    <strong>{f.label}</strong> · {f.count}×{f.durationSec !== null ? ` · ${f.durationSec}s` : ''}
                    {f.maxConfidence !== null ? ` · conf ${Math.round(f.maxConfidence * 100)}%` : ''}
                  </span>
                  <span>+{f.attributedRisk} pts</span>
                </div>
                <div style={{ height: 8, background: 'rgba(255,255,255,0.06)', borderRadius: 4, marginTop: 4 }}>
                  <div style={{ width: `${Math.min(100, f.attributedRisk)}%`, height: '100%', background: CATEGORY_COLOR[f.category], borderRadius: 4 }} />
                </div>
                <div style={{ fontSize: '0.8rem', color: 'var(--muted)', marginTop: 2 }}>
                  {f.evidence} Signal score {f.contributedRisk}/{f.maxRisk}{f.hard ? ' (hard violation)' : ''}.
                </div>
              </div>
            ))}
          </div>
        )}
      </article>

      <article className="card stack" data-testid="timeline">
        <h3 style={{ margin: 0 }}>Timeline ({visibleEvents.length} events)</h3>
        <svg viewBox="0 0 1000 40" style={{ width: '100%', height: 40 }} role="img" aria-label="Event timeline">
          <line x1="0" y1="20" x2="1000" y2="20" stroke="rgba(255,255,255,0.2)" />
          {visibleEvents.map((e) => {
            const x = ((e.timestamp - start) / span) * 1000;
            const dur = Number(e.metadata?.durationMs ?? 0);
            const w = Math.max(3, (dur / span) * 1000);
            return (
              <rect key={e.id} x={Math.max(0, Math.min(997, x))} y={8} width={w} height={24} rx={1}
                fill={CATEGORY_COLOR[EVENT_CATEGORY[e.eventType] ?? 'info']} opacity={0.85}>
                <title>{`${clock(e.timestamp - start)} ${e.eventType}`}</title>
              </rect>
            );
          })}
        </svg>
        <div style={{ maxHeight: 280, overflowY: 'auto', fontFamily: 'monospace', fontSize: '0.8rem' }}>
          {visibleEvents.map((e) => (
            <div key={e.id} style={{ padding: '3px 0', borderBottom: '1px solid rgba(255,255,255,0.04)' }}>
              <span style={{ color: 'var(--muted)' }}>{clock(e.timestamp - start)}</span>{' '}
              <span style={{ color: CATEGORY_COLOR[EVENT_CATEGORY[e.eventType] ?? 'info'] }}>{e.eventType}</span>
              {e.questionIndex !== undefined && e.questionIndex !== null && <span style={{ color: 'var(--muted)' }}> · Q{e.questionIndex + 1}</span>}
              {e.metadata?.durationMs ? ` · ${Math.round(Number(e.metadata.durationMs) / 1000)}s` : ''}
              {e.metadata?.confidence ? ` · conf ${Number(e.metadata.confidence).toFixed(2)}` : ''}
              {e.metadata?.simulated ? <span style={{ color: 'var(--muted)' }}> · simulated</span> : null}
            </div>
          ))}
        </div>
      </article>

      <article className="card stack">
        <h3 style={{ margin: 0 }}>Answers</h3>
        {questions.map((q, i) => (
          <div key={q.id} style={{ borderTop: '1px solid var(--panel-border)', paddingTop: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <strong>{i + 1}. {q.title}</strong>
              <span>{q.answer?.score ?? 0}/{q.points}</span>
            </div>
            {q.type !== 'coding' && q.options && (
              <div style={{ fontSize: '0.9rem', color: 'var(--muted)' }}>
                Chose: {q.answer?.selectedOption !== undefined ? q.options[q.answer.selectedOption] : '–'} · Correct: {q.options[q.correctOption ?? 0]}
              </div>
            )}
            {q.type === 'coding' && q.answer?.code && (
              <>
                <div style={{ fontSize: '0.9rem', color: 'var(--muted)' }}>
                  {q.answer.language} · {q.answer.passedCount ?? 0}/{q.answer.totalCount ?? 0} tests passed
                  {q.answer.testResults && ` (${q.answer.testResults.map((t) => (t.passed ? '✓' : '✗')).join('')})`}
                  {q.answer.plagiarismScore !== undefined && ` · similarity ${Math.round(q.answer.plagiarismScore * 100)}%`}
                </div>
                <pre style={{ background: '#111315', padding: 10, borderRadius: 6, fontSize: '0.8rem', maxHeight: 220, overflow: 'auto' }}>{q.answer.code}</pre>
              </>
            )}
          </div>
        ))}
      </article>

      <article className="card stack" data-testid="decision">
        <h3 style={{ margin: 0 }}>Decision</h3>
        <p style={{ margin: 0, color: 'var(--muted)' }}>
          Current: <strong>{session.review?.decision ?? 'pending'}</strong>
          {session.review?.reviewedAt && ` · ${new Date(session.review.reviewedAt).toLocaleString()}`}
          {session.review?.reviewerId?.name && ` by ${session.review.reviewerId.name}`}
        </p>
        <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes for the record (what you checked, why)" />
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button className="button primary" disabled={saving} onClick={() => decide('cleared')}>Clear candidate</button>
          <button className="button" disabled={saving} onClick={() => decide('confirmed')}>Confirm violation</button>
          <button className="button outline" disabled={saving} onClick={() => decide('pending')}>Reset to pending</button>
          {session.status === 'active' && <button className="button outline" onClick={() => setLock(true)}>Lock session</button>}
          {session.status === 'locked' && <button className="button outline" onClick={() => setLock(false)}>Unlock session</button>}
        </div>
      </article>
    </AppShell>
  );
}
