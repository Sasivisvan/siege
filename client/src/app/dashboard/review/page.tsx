"use client";

// Integrity review queue: every session of the recruiter's exams, highest
// risk first, with SEB status and the reviewer's decision.

import { useEffect, useState } from 'react';
import { AppShell } from '@/components/ui/app-shell';
import { useAuth } from '@/lib/auth-context';
import { apiFetch } from '@/lib/api';

interface SessionRow {
  id: string;
  candidateId: { name: string; email: string } | null;
  examId: { title: string; id?: string; _id?: string } | null;
  status: string;
  riskScore: number;
  riskLevel: string;
  isFlagged: boolean;
  score?: number;
  maxScore?: number;
  startedAt: string;
  seb?: { mode: string; verified: boolean };
  review?: { decision: string };
}

const LEVEL_COLOR: Record<string, string> = {
  clean: '#4ade80', low: '#a3a3a3', medium: '#ffd166', high: '#ff9f43', critical: '#ff4d4d',
};

export default function ReviewQueuePage() {
  const { user, isAuthenticated, isLoading } = useAuth();
  const [sessions, setSessions] = useState<SessionRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [decision, setDecision] = useState('');

  useEffect(() => {
    if (!isAuthenticated || user?.role === 'candidate') return;
    const params = new URLSearchParams({ limit: '50' });
    const examId = new URLSearchParams(window.location.search).get('examId');
    if (examId) params.set('examId', examId);
    if (flaggedOnly) params.set('flagged', 'true');
    if (decision) params.set('decision', decision);
    setLoading(true);
    apiFetch<{ data: { sessions: SessionRow[] } }>(`/api/sessions?${params}`)
      .then((res) => setSessions(res.data.sessions))
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, [isAuthenticated, user, flaggedOnly, decision]);

  if (isLoading) return <AppShell eyebrow="Integrity" title="Loading..." description="" />;
  if (!isAuthenticated || user?.role === 'candidate') {
    return <AppShell eyebrow="Access denied" title="Reviewers only" description="Sign in with a recruiter account to review sessions." primaryCta={{ label: 'Sign in', href: '/login' }} />;
  }

  const flagged = sessions.filter((s) => s.isFlagged).length;

  return (
    <AppShell
      eyebrow="Integrity"
      title="Session review queue"
      description="Every exam session, highest risk first. Scores are advisory: open a session to see the evidence behind it and record a decision."
    >
      <div className="card" style={{ display: 'flex', gap: 16, alignItems: 'center', flexWrap: 'wrap' }}>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input type="checkbox" checked={flaggedOnly} onChange={(e) => setFlaggedOnly(e.target.checked)} /> Flagged only
        </label>
        <select value={decision} onChange={(e) => setDecision(e.target.value)}>
          <option value="">Any decision</option>
          <option value="pending">Pending review</option>
          <option value="cleared">Cleared</option>
          <option value="confirmed">Violation confirmed</option>
        </select>
        <span style={{ color: 'var(--muted)', marginLeft: 'auto' }}>
          {sessions.length} session(s), {flagged} flagged
        </span>
      </div>

      {error && <div className="error-banner">{error}</div>}

      <div className="card" style={{ overflowX: 'auto' }}>
        {loading ? (
          <p>Loading sessions...</p>
        ) : sessions.length === 0 ? (
          <p style={{ color: 'var(--muted)' }}>No sessions yet.</p>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse' }} data-testid="session-table">
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--muted)', fontSize: '0.8rem', textTransform: 'uppercase' }}>
                <th style={{ padding: 8 }}>Candidate</th>
                <th style={{ padding: 8 }}>Exam</th>
                <th style={{ padding: 8 }}>Risk</th>
                <th style={{ padding: 8 }}>Score</th>
                <th style={{ padding: 8 }}>SEB</th>
                <th style={{ padding: 8 }}>Status</th>
                <th style={{ padding: 8 }}>Decision</th>
              </tr>
            </thead>
            <tbody>
              {sessions.map((s) => (
                <tr
                  key={s.id}
                  onClick={() => (window.location.href = `/dashboard/review/${s.id}`)}
                  style={{ borderTop: '1px solid var(--panel-border)', cursor: 'pointer' }}
                >
                  <td style={{ padding: 8 }}>
                    <strong>{s.candidateId?.name ?? 'Unknown'}</strong>
                    <div style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>{s.candidateId?.email}</div>
                  </td>
                  <td style={{ padding: 8 }}>{s.examId?.title}</td>
                  <td style={{ padding: 8 }}>
                    <span style={{ color: LEVEL_COLOR[s.riskLevel] ?? 'inherit', fontWeight: 700 }}>{s.riskScore}%</span>{' '}
                    <span style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>{s.riskLevel}</span>
                    {s.isFlagged && <span className="badge danger" style={{ marginLeft: 6 }}>flagged</span>}
                  </td>
                  <td style={{ padding: 8 }}>{s.maxScore ? `${s.score}/${s.maxScore}` : '–'}</td>
                  <td style={{ padding: 8 }}>
                    {!s.seb || s.seb.mode === 'off' ? '–' : s.seb.verified ? <span className="badge success">verified</span> : <span className="badge warning">absent</span>}
                  </td>
                  <td style={{ padding: 8 }}>{s.status}</td>
                  <td style={{ padding: 8 }}>{s.review?.decision ?? 'pending'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </AppShell>
  );
}
