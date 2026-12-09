// ============================================
// SIEGE Client — Exam Workspace (Live)
// ============================================

"use client";

import { useState, useEffect, useCallback, useRef } from 'react';
import { RiskMeter } from '@/components/proctoring/risk-meter';
import { useProctoring } from '@/hooks/useProctoring';
import { useAuth } from '@/lib/auth-context';
import { apiFetch, ApiError } from '@/lib/api';
import { isInSeb } from '@/lib/seb';
import { clearTelemetryQueue } from '@/lib/telemetry';

type Language = 'javascript' | 'python';

interface Question {
  id: string;
  type: 'coding' | 'mcq' | 'aptitude' | 'theoretical';
  title: string;
  description: string;
  options?: string[];
  testCases?: Array<{ input: string; expectedOutput: string }>;
  hiddenTestCount?: number;
  languages?: Language[];
  starterCode?: Partial<Record<Language, string>>;
  points: number;
}

interface SebStatus {
  mode: 'off' | 'optional' | 'required';
  detected: boolean;
  verified: boolean;
  method?: string | null;
  version?: string;
}

interface ExamData {
  id: string;
  title: string;
  description: string;
  duration: number;
  questions: Question[];
  startedAt?: string;
  sebStatus?: SebStatus | null;
  settings: {
    webcamRequired: boolean;
    fullscreenRequired: boolean;
    copyPasteBlocked: boolean;
    tabSwitchLimit: number;
    showRiskToCandidate?: boolean;
    seb?: { mode: 'off' | 'optional' | 'required' };
  };
}

interface RunResult {
  passedCount: number;
  totalCount: number;
  hiddenTestCount: number;
  results: Array<{ index: number; passed: boolean; status: string; durationMs: number; input?: string; expectedOutput?: string; actualOutput?: string; stderr?: string }>;
}

type CodeAnswer = { code: string; language: Language };
type Answer = number | CodeAnswer;

const LANG_LABEL: Record<Language, string> = { javascript: 'JavaScript (Node)', python: 'Python 3' };

function formatTime(s: number): string {
  const m = Math.floor(s / 60);
  return `${m}:${(s % 60).toString().padStart(2, '0')}`;
}

export function ExamWorkspace({ examId }: { examId: string }) {
  const { isAuthenticated, isLoading } = useAuth();

  const [sessionId, setSessionId] = useState<string | null>(null);
  const [hmacSecret, setHmacSecret] = useState<string | null>(null);
  const [exam, setExam] = useState<ExamData | null>(null);
  const [currentQ, setCurrentQ] = useState(0);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [runResults, setRunResults] = useState<Record<string, RunResult | { error: string }>>({});
  const [running, setRunning] = useState(false);
  const [timeLeft, setTimeLeft] = useState<number | null>(null);
  const [status, setStatus] = useState<'loading' | 'active' | 'submitting' | 'submitted' | 'error' | 'seb'>('loading');
  const [error, setError] = useState('');
  const [sebInfo, setSebInfo] = useState<{ code: string; launchUrl?: string; configUrl?: string } | null>(null);
  const [result, setResult] = useState<{ score?: number; maxScore?: number } | null>(null);
  const saveTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  const proctoring = useProctoring({
    sessionId,
    hmacSecret,
    enabled: status === 'active',
    webcamRequired: exam?.settings.webcamRequired ?? true,
    copyPasteBlocked: exam?.settings.copyPasteBlocked ?? true,
    currentQuestion: currentQ,
  });

  // --- Not logged in (e.g. first page inside Safe Exam Browser): go to login and come back
  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      window.location.href = `/login?next=${encodeURIComponent(`/exam?id=${examId}`)}`;
    }
  }, [isLoading, isAuthenticated, examId]);

  // --- Start (or resume) the session ---
  const hasStarted = useRef(false);
  useEffect(() => {
    if (!isAuthenticated || hasStarted.current) return;
    hasStarted.current = true;
    (async () => {
      try {
        const res = await apiFetch<{ data: { sessionId: string; hmacSecret: string; exam: ExamData } }>(
          `/api/exams/${examId}/start`,
          { method: 'POST' }
        );
        clearTelemetryQueue(res.data.sessionId);
        setSessionId(res.data.sessionId);
        setHmacSecret(res.data.hmacSecret);
        setExam(res.data.exam);
        const started = res.data.exam.startedAt ? new Date(res.data.exam.startedAt).getTime() : Date.now();
        const remaining = Math.max(0, Math.round((started + res.data.exam.duration * 60_000 - Date.now()) / 1000));
        setTimeLeft(remaining);
        // starter code for coding questions
        const initial: Record<string, Answer> = {};
        for (const q of res.data.exam.questions) {
          if (q.type === 'coding') {
            const lang = (q.languages?.[0] ?? 'javascript') as Language;
            initial[q.id] = { language: lang, code: q.starterCode?.[lang] ?? '' };
          }
        }
        setAnswers(initial);
        setStatus('active');
      } catch (err) {
        if (err instanceof ApiError && (err.code === 'SEB_REQUIRED' || err.code === 'SEB_INVALID')) {
          setSebInfo({ code: err.code, ...(err.details as { launchUrl?: string; configUrl?: string }) });
          setStatus('seb');
          return;
        }
        setError(err instanceof Error ? err.message : 'Failed to start exam');
        setStatus('error');
      }
    })();
  }, [isAuthenticated, examId]);

  // --- Autosave ---
  const saveAnswer = useCallback(
    async (questionId: string, value: Answer) => {
      if (!sessionId) return;
      const body: Record<string, unknown> = { sessionId, questionId };
      if (typeof value === 'number') body.selectedOption = value;
      else Object.assign(body, value);
      try {
        await apiFetch('/api/submissions', { method: 'POST', body: JSON.stringify(body) });
      } catch (err) {
        console.error('[ExamWorkspace] autosave failed', err);
      }
    },
    [sessionId]
  );

  const setAnswer = useCallback(
    (questionId: string, value: Answer, debounceMs = 0) => {
      setAnswers((prev) => ({ ...prev, [questionId]: value }));
      clearTimeout(saveTimers.current[questionId]);
      saveTimers.current[questionId] = setTimeout(() => saveAnswer(questionId, value), debounceMs);
    },
    [saveAnswer]
  );

  // --- Run code against visible tests ---
  const runCode = useCallback(
    async (q: Question) => {
      const ans = answers[q.id] as CodeAnswer | undefined;
      if (!sessionId || !ans?.code.trim()) return;
      setRunning(true);
      try {
        const res = await apiFetch<{ data: RunResult }>('/api/submissions/run', {
          method: 'POST',
          body: JSON.stringify({ sessionId, questionId: q.id, language: ans.language, code: ans.code }),
        });
        setRunResults((prev) => ({ ...prev, [q.id]: res.data }));
        saveAnswer(q.id, ans);
      } catch (err) {
        setRunResults((prev) => ({ ...prev, [q.id]: { error: err instanceof Error ? err.message : 'Run failed' } }));
      } finally {
        setRunning(false);
      }
    },
    [answers, sessionId, saveAnswer]
  );

  // --- Submit ---
  const handleSubmit = useCallback(
    async (auto = false) => {
      if (!sessionId || !exam) return;
      if (!auto && !window.confirm('Submit the exam? You cannot change answers afterwards.')) return;
      setStatus('submitting');
      try {
        // save everything that is still pending, then flush proctoring events
        // (untouched starter code is not an answer)
        const touched = Object.entries(answers).filter(([qid, v]) => {
          if (typeof v === 'number') return true;
          const q = exam.questions.find((x) => x.id === qid);
          return v.code.trim() !== '' && v.code !== (q?.starterCode?.[v.language] ?? '');
        });
        await Promise.all(touched.map(([qid, v]) => saveAnswer(qid, v)));
        await proctoring.finish();
        const res = await apiFetch<{ data: { session: { score?: number; maxScore?: number } } }>(
          `/api/exams/${exam.id}/submit`,
          { method: 'POST', body: JSON.stringify({ sessionId }) }
        );
        setResult(res.data.session);
        setStatus('submitted');
        if (document.fullscreenElement) document.exitFullscreen().catch(() => undefined);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Submit failed');
        setStatus('active');
      }
    },
    [sessionId, exam, answers, saveAnswer, proctoring]
  );

  // --- Countdown ---
  useEffect(() => {
    if (status !== 'active' || timeLeft === null) return;
    if (timeLeft <= 0) {
      handleSubmit(true);
      return;
    }
    const t = setTimeout(() => setTimeLeft((s) => (s !== null ? s - 1 : null)), 1000);
    return () => clearTimeout(t);
  }, [status, timeLeft, handleSubmit]);

  // --- Render ---

  if (status === 'loading') return <section className="card"><h2>Loading exam...</h2></section>;

  if (status === 'seb' && sebInfo) {
    return (
      <section className="card stack" style={{ maxWidth: 640, margin: '40px auto', textAlign: 'center' }} data-testid="seb-required">
        <h2>🔒 Safe Exam Browser required</h2>
        <p>
          {sebInfo.code === 'SEB_INVALID'
            ? 'Safe Exam Browser is running, but its configuration does not match this exam. Quit SEB and start again from the link below.'
            : 'This exam can only be taken inside Safe Exam Browser, which locks your computer to the exam for its duration.'}
        </p>
        {sebInfo.launchUrl && (
          <a className="button primary" href={sebInfo.launchUrl} style={{ alignSelf: 'center' }}>
            Launch in Safe Exam Browser
          </a>
        )}
        {sebInfo.configUrl && (
          <p style={{ fontSize: '0.85rem', color: 'var(--muted)' }}>
            Nothing happens? Install Safe Exam Browser from safeexambrowser.org, then{' '}
            <a href={sebInfo.configUrl}>download the exam configuration (.seb)</a> and open it.
          </p>
        )}
      </section>
    );
  }

  if (status === 'error') {
    return (
      <section className="card stack">
        <h2>Could not open the exam</h2>
        <p>{error}</p>
        <a href="/dashboard" className="button">Back to dashboard</a>
      </section>
    );
  }

  if (status === 'submitted') {
    const inSeb = isInSeb();
    return (
      <section className="card stack" style={{ maxWidth: 640, margin: '40px auto' }} data-testid="exam-submitted">
        <h2>Exam submitted ✅</h2>
        {result?.maxScore ? (
          <p>
            Auto-graded score: <strong>{result.score} / {result.maxScore}</strong> (coding answers were run against hidden tests).
          </p>
        ) : null}
        <p>Your answers and proctoring report were sent to the reviewer.</p>
        {inSeb ? (
          <a href="/exam/finished" className="button primary">Quit Safe Exam Browser</a>
        ) : (
          <a href="/dashboard" className="button primary">Go to dashboard</a>
        )}
      </section>
    );
  }

  if (!exam) return null;

  if (proctoring.isLocked) {
    return (
      <section className="card stack" style={{ textAlign: 'center', marginTop: 40 }}>
        <h2>🔒 Session locked</h2>
        <p>Your session was locked by the proctor or because the connection was lost. Contact your instructor.</p>
        <a href="/dashboard" className="button">Return to dashboard</a>
      </section>
    );
  }

  // Inside SEB the window is already a locked kiosk; elsewhere require fullscreen
  if (exam.settings.fullscreenRequired && !proctoring.isFullscreen && !isInSeb()) {
    return (
      <section className="card stack" style={{ textAlign: 'center', marginTop: 40 }}>
        <h2>Fullscreen required</h2>
        <p>This exam runs in fullscreen. Leaving fullscreen is recorded in your proctoring report.</p>
        <button
          className="button primary"
          data-testid="enter-fullscreen"
          onClick={() => document.documentElement.requestFullscreen?.().catch(console.error)}
          style={{ alignSelf: 'center' }}
        >
          Enter fullscreen and start
        </button>
      </section>
    );
  }

  const question = exam.questions[currentQ];
  const seb = exam.sebStatus;
  const sebMode = exam.settings.seb?.mode ?? 'off';

  return (
    <section className="workspace" data-testid="exam-workspace">
      {proctoring.tabSwitchCount > 0 && (
        <div className="error-banner" style={{ marginBottom: 16 }}>
          You left the exam window {proctoring.tabSwitchCount} time(s). Each switch is recorded in your proctoring report.
        </div>
      )}
      {error && <div className="error-banner" style={{ marginBottom: 16 }}>{error}</div>}

      <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <h3 style={{ margin: 0 }}>{exam.title}</h3>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          {sebMode !== 'off' && (
            <span className={`badge ${seb?.verified ? 'success' : 'warning'}`} data-testid="seb-badge">
              {seb?.verified ? `SEB verified${seb.version ? ` (${seb.version})` : ''}` : 'Not in Safe Exam Browser'}
            </span>
          )}
          <span style={{ fontFamily: 'monospace', fontSize: '1.2rem', fontWeight: timeLeft !== null && timeLeft < 300 ? 700 : 400 }}>
            ⏱ {timeLeft !== null ? formatTime(timeLeft) : '--:--'}
          </span>
        </div>
      </div>

      <div className="workspace-grid">
        <article className="card stack">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h2 style={{ margin: 0 }}>
              {currentQ + 1}. {question.title}
            </h2>
            <span style={{ color: 'var(--muted)' }}>{question.points} pts</span>
          </div>
          <p style={{ whiteSpace: 'pre-wrap' }}>{question.description}</p>

          {question.type === 'coding' && (
            <CodingPanel
              question={question}
              answer={answers[question.id] as CodeAnswer | undefined}
              onChange={(v) => setAnswer(question.id, v, 1500)}
              onRun={() => runCode(question)}
              running={running}
              result={runResults[question.id]}
            />
          )}

          {(question.type === 'mcq' || question.type === 'aptitude') && question.options && (
            <div className="stack">
              {question.options.map((opt, i) => (
                <label
                  key={i}
                  className="option-label"
                  style={{
                    display: 'flex', gap: 12, alignItems: 'center', padding: '12px 16px', borderRadius: 12, cursor: 'pointer',
                    background: answers[question.id] === i ? 'rgba(255, 255, 255, 0.15)' : 'transparent',
                    border: `1px solid ${answers[question.id] === i ? 'var(--text)' : 'var(--panel-border)'}`,
                  }}
                >
                  <input type="radio" name={`q-${question.id}`} checked={answers[question.id] === i} onChange={() => setAnswer(question.id, i)} />
                  <span>{opt}</span>
                </label>
              ))}
            </div>
          )}

          <div className="actions">
            <button className="button" disabled={currentQ === 0} onClick={() => setCurrentQ((c) => c - 1)}>
              ← Previous
            </button>
            {currentQ < exam.questions.length - 1 ? (
              <button className="button primary" onClick={() => setCurrentQ((c) => c + 1)}>
                Next →
              </button>
            ) : (
              <button className="button primary" data-testid="submit-exam" disabled={status === 'submitting'} onClick={() => handleSubmit(false)}>
                {status === 'submitting' ? 'Submitting...' : 'Submit exam'}
              </button>
            )}
          </div>
        </article>

        <div className="stack">
          {exam.settings.showRiskToCandidate && <RiskMeter score={proctoring.riskScore} />}

          <article className="card" data-testid="proctor-panel">
            <h3>Proctoring</h3>
            {(proctoring.environment?.lowLight || proctoring.lowLight) && (
              <div className="badge warning" data-testid="env-check-low-light" style={{ display: 'block', whiteSpace: 'normal', marginBottom: 8, padding: '8px 10px' }}>
                Environment check: your camera image is too dark for reliable detection. Turn on a light in front of you.
                While it stays dark, camera evidence for this session is marked as degraded for the reviewer.
              </div>
            )}
            <div style={{ marginBottom: 12, borderRadius: 8, overflow: 'hidden', background: '#000', width: '100%', aspectRatio: '4/3', position: 'relative' }}>
              {!proctoring.webcamReady && (
                <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff', padding: 12, textAlign: 'center', fontSize: '0.85rem' }}>
                  {proctoring.cameraError ? `Camera unavailable: ${proctoring.cameraError}` : 'Starting camera...'}
                </div>
              )}
              <video ref={proctoring.videoRef} autoPlay playsInline muted style={{ position: 'absolute', opacity: 0, width: 1, height: 1 }} />
              <canvas ref={proctoring.canvasRef} style={{ position: 'absolute', inset: 0, width: '100%', height: '100%' }} />
            </div>
            <p style={{ margin: '4px 0' }}>
              Faces: <strong data-testid="faces-count" style={{ color: proctoring.facesCount === 1 ? '#4ade80' : '#ff6b6b' }}>{proctoring.facesCount}</strong>
              {' · '}Phones: <strong style={{ color: proctoring.phonesCount ? '#ff6b6b' : 'inherit' }}>{proctoring.phonesCount}</strong>
              {' · '}Head: {proctoring.headAway ? 'turned away' : 'on screen'}
            </p>
            <p style={{ margin: '4px 0', fontSize: '0.85rem', color: 'var(--muted)' }}>
              {proctoring.modelsReady ? 'AI models loaded (on-device)' : 'Loading AI models...'}
              {proctoring.perf && proctoring.perf.frames > 0 && (
                <> · {proctoring.perf.totalP50} ms/frame p50 ({proctoring.perf.backend})</>
              )}
            </p>
            <p style={{ margin: '4px 0', fontSize: '0.85rem', color: 'var(--muted)' }}>
              Fullscreen: {proctoring.isFullscreen ? 'on' : 'off'} · Tab switches: {proctoring.tabSwitchCount}
            </p>
          </article>

          <article className="card">
            <h3>Questions</h3>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
              {exam.questions.map((q, i) => (
                <button
                  key={q.id}
                  onClick={() => setCurrentQ(i)}
                  style={{
                    width: 40, height: 40, borderRadius: 8, border: 'none', cursor: 'pointer', fontWeight: 600,
                    background: i === currentQ ? 'var(--accent)' : answers[q.id] !== undefined ? 'var(--accent-glow)' : 'rgba(255, 255, 255, 0.05)',
                    color: i === currentQ ? '#000000' : 'var(--text)',
                  }}
                >
                  {i + 1}
                </button>
              ))}
            </div>
          </article>
        </div>
      </div>
    </section>
  );
}

function CodingPanel({
  question,
  answer,
  onChange,
  onRun,
  running,
  result,
}: {
  question: Question;
  answer?: CodeAnswer;
  onChange: (v: CodeAnswer) => void;
  onRun: () => void;
  running: boolean;
  result?: RunResult | { error: string };
}) {
  const languages = (question.languages?.length ? question.languages : ['javascript', 'python']) as Language[];
  const lang = answer?.language ?? languages[0];
  const code = answer?.code ?? '';

  return (
    <div className="stack" data-testid="coding-panel">
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <select
          value={lang}
          data-testid="language-select"
          onChange={(e) => {
            const next = e.target.value as Language;
            const starter = question.starterCode?.[next] ?? '';
            const keep = code.trim() && code !== (question.starterCode?.[lang] ?? '');
            onChange({ language: next, code: keep ? code : starter });
          }}
        >
          {languages.map((l) => (
            <option key={l} value={l}>{LANG_LABEL[l]}</option>
          ))}
        </select>
        <span style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>Reads stdin, prints to stdout</span>
      </div>
      <textarea
        rows={16}
        spellCheck={false}
        data-testid="code-editor"
        value={code}
        onChange={(e) => onChange({ language: lang, code: e.target.value })}
        onKeyDown={(e) => {
          if (e.key === 'Tab') {
            e.preventDefault();
            const el = e.currentTarget;
            const { selectionStart: s, selectionEnd: end } = el;
            const next = code.slice(0, s) + '    ' + code.slice(end);
            onChange({ language: lang, code: next });
            requestAnimationFrame(() => el.setSelectionRange(s + 4, s + 4));
          }
        }}
        placeholder="Write your solution here..."
        style={{ fontFamily: 'ui-monospace, Menlo, monospace', fontSize: '0.9rem', width: '100%', padding: 12, borderRadius: 'var(--radius-sm)', background: '#111315', color: 'var(--text)', border: '1px solid var(--panel-border)' }}
      />
      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>
        <button className="button" data-testid="run-code" onClick={onRun} disabled={running || !code.trim()}>
          {running ? 'Running...' : '▶ Run sample tests'}
        </button>
        <span style={{ fontSize: '0.8rem', color: 'var(--muted)' }}>
          {question.testCases?.length ?? 0} sample test(s) · {question.hiddenTestCount ?? 0} hidden test(s) graded on submit
        </span>
      </div>
      {result && 'error' in result && <div className="error-banner">{result.error}</div>}
      {result && !('error' in result) && (
        <div className="card" style={{ background: 'var(--bg-core)' }} data-testid="run-results">
          <strong>
            {result.passedCount}/{result.totalCount} sample tests passed
          </strong>
          {result.results.map((r) => (
            <div key={r.index} style={{ fontFamily: 'monospace', fontSize: '0.8rem', marginTop: 8 }}>
              <span style={{ color: r.passed ? '#4ade80' : '#ff6b6b' }}>{r.passed ? '✓' : '✗'}</span> test {r.index + 1} ·{' '}
              {r.status} · {r.durationMs} ms
              {!r.passed && (
                <pre style={{ whiteSpace: 'pre-wrap', margin: '4px 0 0 0', color: 'var(--muted)' }}>
                  {`input:    ${r.input}\nexpected: ${r.expectedOutput}\ngot:      ${r.actualOutput}${r.stderr ? `\nstderr:   ${r.stderr}` : ''}`}
                </pre>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
