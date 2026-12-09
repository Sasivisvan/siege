// End-to-end API flow against an in-memory MongoDB:
// recruiter authors an exam -> candidate takes it (MCQ + sandboxed code,
// HMAC-signed telemetry) -> server scores risk -> reviewer reviews.
// Plus the Safe Exam Browser gate for a "SEB required" exam.

process.env.NODE_ENV = 'test';
process.env.PUBLIC_BASE_URL = 'http://exam.test:3000';

import crypto from 'crypto';
import mongoose from 'mongoose';
import request from 'supertest';
import { MongoMemoryServer } from 'mongodb-memory-server';
import app from '../src/app';
import { computeRequestHash } from '../src/services/seb/keys';

let mongo: MongoMemoryServer;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

async function register(email: string, role: 'recruiter' | 'candidate') {
  const res = await request(app)
    .post('/api/auth/register')
    .send({ email, password: 'test-pass-123', name: email.split('@')[0], role });
  expect(res.status).toBe(201);
  return res.body.data.token as string;
}

const sign = (body: string, secret: string) => crypto.createHmac('sha256', secret).update(body).digest('hex');

function examPayload(sebMode: 'off' | 'optional' | 'required') {
  return {
    title: `Flow exam (${sebMode})`,
    description: 'API flow test',
    duration: 30,
    isPublished: true,
    settings: { seb: { mode: sebMode, quitPassword: 'let-me-out' } },
    questions: [
      { type: 'mcq', title: 'Pick B', description: 'Choose B', points: 5, options: ['A', 'B', 'C'], correctOption: 1 },
      {
        type: 'coding', title: 'Add', description: 'Print a+b', points: 20, languages: ['javascript', 'python'],
        testCases: [
          { input: '1\n2', expectedOutput: '3', isHidden: false },
          { input: '-5\n5', expectedOutput: '0', isHidden: true },
          { input: '10\n7', expectedOutput: '17', isHidden: true },
          { input: '2\n2', expectedOutput: '4', isHidden: true },
        ],
      },
    ],
  };
}

describe('exam lifecycle', () => {
  let recruiter: string;
  let candidate: string;
  let examId: string;
  let sessionId: string;
  let hmacSecret: string;
  let mcqId: string;
  let codeId: string;

  it('recruiter authors an exam; the quit password is stored hashed', async () => {
    recruiter = await register('rec@flow.test', 'recruiter');
    candidate = await register('cand@flow.test', 'candidate');
    const res = await request(app).post('/api/exams').set('Authorization', `Bearer ${recruiter}`).send(examPayload('optional'));
    expect(res.status).toBe(201);
    examId = res.body.data.exam.id;
    const seb = res.body.data.exam.settings.seb;
    expect(seb.mode).toBe('optional');
    expect(seb.quitPassword).toBeUndefined();
    expect(seb.quitPasswordHash).toBe(crypto.createHash('sha256').update('let-me-out').digest('hex'));
  });

  it('candidate starts it without answers, hidden tests or SEB secrets', async () => {
    const res = await request(app).post(`/api/exams/${examId}/start`).set('Authorization', `Bearer ${candidate}`);
    expect(res.status).toBe(201);
    ({ sessionId, hmacSecret } = res.body.data);
    const exam = res.body.data.exam;
    const [mcq, code] = exam.questions;
    mcqId = mcq.id;
    codeId = code.id;
    expect(mcq.correctOption).toBeUndefined();
    expect(code.testCases).toHaveLength(1);
    expect(code.hiddenTestCount).toBe(3);
    expect(exam.settings.seb).toEqual({ mode: 'optional' });
    expect(exam.sebStatus.verified).toBe(false);
  });

  it('runs code against visible tests only', async () => {
    const res = await request(app)
      .post('/api/submissions/run')
      .set('Authorization', `Bearer ${candidate}`)
      .send({ sessionId, questionId: codeId, language: 'python', code: 'print(int(input()) + int(input()))' });
    expect(res.status).toBe(200);
    expect(res.body.data.totalCount).toBe(1);
    expect(res.body.data.passedCount).toBe(1);
    expect(res.body.data.hiddenTestCount).toBe(3);
  });

  it('autosaves answers', async () => {
    const auth = { Authorization: `Bearer ${candidate}` };
    expect((await request(app).post('/api/submissions').set(auth).send({ sessionId, questionId: mcqId, selectedOption: 1 })).status).toBe(200);
    // passes 3 of 4 tests: wrong when the sum is zero
    const code = 'a=int(input());b=int(input());print(a+b if a+b else 1)';
    expect((await request(app).post('/api/submissions').set(auth).send({ sessionId, questionId: codeId, code, language: 'python' })).status).toBe(200);
  });

  it('accepts HMAC-signed telemetry and returns the server-side risk', async () => {
    const body = JSON.stringify({
      sessionId,
      events: [
        { eventType: 'TAB_SWITCH', timestamp: Date.now(), metadata: { type: 'blur' } },
        { eventType: 'PHONE_DETECTED', timestamp: Date.now(), metadata: { confidence: 0.77 } },
      ],
    });
    const res = await request(app)
      .post('/api/telemetry')
      .set('Authorization', `Bearer ${candidate}`)
      .set('Content-Type', 'application/json')
      .set('X-HMAC-Signature', sign(body, hmacSecret))
      .send(body);
    expect(res.status).toBe(200);
    expect(res.body.data.received).toBe(2);
    expect(res.body.data.sessionRisk).toBeGreaterThan(40);
  });

  it('rejects unknown telemetry event types', async () => {
    const body = JSON.stringify({ sessionId, events: [{ eventType: 'NOT_REAL', timestamp: 1 }] });
    const res = await request(app).post('/api/telemetry').set('Authorization', `Bearer ${candidate}`)
      .set('Content-Type', 'application/json').set('X-HMAC-Signature', sign(body, hmacSecret)).send(body);
    expect(res.status).toBe(400);
  });

  it('flags tampered telemetry (bad HMAC) but still lets the candidate submit', async () => {
    const body = JSON.stringify({ sessionId, events: [{ eventType: 'TAB_SWITCH', timestamp: Date.now() }] });
    const res = await request(app).post('/api/telemetry').set('Authorization', `Bearer ${candidate}`)
      .set('Content-Type', 'application/json').set('X-HMAC-Signature', 'ab'.repeat(32)).send(body);
    expect(res.status).toBe(403);

    const submit = await request(app).post(`/api/exams/${examId}/submit`).set('Authorization', `Bearer ${candidate}`).send({ sessionId });
    expect(submit.status).toBe(200);
    expect(submit.body.data.session.status).toBe('completed');
    // MCQ 5 + coding 20 * 3/4 = 20
    expect(submit.body.data.session.score).toBe(20);
    expect(submit.body.data.session.maxScore).toBe(25);
  });

  it('reviewer sees the flagged session with an explainable breakdown and graded code', async () => {
    const list = await request(app).get('/api/sessions?flagged=true').set('Authorization', `Bearer ${recruiter}`);
    expect(list.status).toBe(200);
    expect(list.body.data.sessions).toHaveLength(1);

    const detail = await request(app).get(`/api/sessions/${sessionId}`).set('Authorization', `Bearer ${recruiter}`);
    expect(detail.status).toBe(200);
    const { risk, events, questions, session } = detail.body.data;
    expect(risk.totalRisk).toBe(100); // API_MANIPULATION is a hard violation
    expect(risk.breakdown[0].eventType).toBe('API_MANIPULATION');
    expect(risk.breakdown.map((b: any) => b.eventType)).toEqual(
      expect.arrayContaining(['TAB_SWITCH', 'PHONE_DETECTED', 'SEB_ABSENT'])
    );
    expect(risk.explanation).toContain('100% risk (Critical)');
    expect(events.length).toBeGreaterThanOrEqual(4);
    expect(session.isFlagged).toBe(true);
    const code = questions.find((q: any) => q.type === 'coding');
    expect(code.answer.passedCount).toBe(3);
    expect(code.answer.testResults).toHaveLength(4);
  });

  it('records the reviewer decision', async () => {
    const res = await request(app).patch(`/api/sessions/${sessionId}/review`).set('Authorization', `Bearer ${recruiter}`)
      .send({ decision: 'confirmed', notes: 'Phone visible at 10:42.' });
    expect(res.status).toBe(200);
    expect(res.body.data.session.review.decision).toBe('confirmed');
  });

  it('other recruiters cannot read the session', async () => {
    const other = await register('other@flow.test', 'recruiter');
    const res = await request(app).get(`/api/sessions/${sessionId}`).set('Authorization', `Bearer ${other}`);
    expect(res.status).toBe(403);
  });
});

describe('Safe Exam Browser required', () => {
  let recruiter: string;
  let candidate: string;
  let examId: string;
  let configKey: string;

  beforeAll(async () => {
    recruiter = await register('rec2@flow.test', 'recruiter');
    candidate = await register('cand2@flow.test', 'candidate');
    const res = await request(app).post('/api/exams').set('Authorization', `Bearer ${recruiter}`).send(examPayload('required'));
    examId = res.body.data.exam.id;
  });

  it('serves a .seb plist publicly and exposes the Config Key to the owner', async () => {
    const file = await request(app).get(`/api/seb/exams/${examId}/config.seb`);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toContain('application/seb');
    expect(file.text).toContain('<key>startURL</key>');
    expect(file.text).toContain(`http://exam.test:3000/login?next=%2Fexam%3Fid%3D${examId}`);
    expect(file.text).toContain('<key>hashedQuitPassword</key>');
    expect(file.text).toContain('<key>sendBrowserExamKey</key>');

    const info = await request(app).get(`/api/seb/exams/${examId}/info`).set('Authorization', `Bearer ${recruiter}`);
    configKey = info.body.data.configKey;
    expect(configKey).toMatch(/^[0-9a-f]{64}$/);
    expect(file.headers['x-siege-config-key']).toBe(configKey);
    expect(info.body.data.launchUrl).toBe(`seb://exam.test:3000/api/seb/exams/${examId}/config.seb`);

    const asCandidate = await request(app).get(`/api/seb/exams/${examId}/info`).set('Authorization', `Bearer ${candidate}`);
    expect(asCandidate.body.data.configKey).toBeUndefined();
  });

  it('refuses a normal browser with SEB_REQUIRED and a launch link', async () => {
    const res = await request(app).post(`/api/exams/${examId}/start`).set('Authorization', `Bearer ${candidate}`);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('SEB_REQUIRED');
    expect(res.body.error.details.launchUrl).toMatch(/^seb:\/\//);
  });

  it('refuses wrong keys with SEB_INVALID', async () => {
    const res = await request(app).post(`/api/exams/${examId}/start`).set('Authorization', `Bearer ${candidate}`)
      .set('X-SafeExamBrowser-ConfigKeyHash', 'f'.repeat(64));
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('SEB_INVALID');
  });

  it('refuses a valid hash replayed on a different URL', async () => {
    const hashForOtherUrl = computeRequestHash(`http://exam.test:3000/api/exams/${examId}/submit`, configKey);
    const res = await request(app).post(`/api/exams/${examId}/start`).set('Authorization', `Bearer ${candidate}`)
      .set('X-SafeExamBrowser-ConfigKeyHash', hashForOtherUrl);
    expect(res.status).toBe(403);
  });

  it('accepts X-SafeExamBrowser-ConfigKeyHash = SHA256(requestUrl + ConfigKey)', async () => {
    const url = `http://exam.test:3000/api/exams/${examId}/start`;
    const res = await request(app).post(`/api/exams/${examId}/start`).set('Authorization', `Bearer ${candidate}`)
      .set('User-Agent', 'Mozilla/5.0 SEB/3.4')
      .set('X-SafeExamBrowser-ConfigKeyHash', computeRequestHash(url, configKey));
    expect(res.status).toBe(201);
    expect(res.body.data.exam.sebStatus).toMatchObject({ verified: true, method: 'header-config-key', version: '3.4' });
  });

  it('accepts the JS API value (SafeExamBrowser.security.configKey) for the page URL', async () => {
    const pageUrl = `http://exam.test:3000/exam?id=${examId}`;
    const res = await request(app).get(`/api/seb/exams/${examId}/check`).set('Authorization', `Bearer ${candidate}`)
      .set('X-Siege-Seb-Url', pageUrl)
      .set('X-Siege-Seb-ConfigKey', computeRequestHash(pageUrl, configKey));
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ verified: true, method: 'js-api' });

    const foreign = await request(app).get(`/api/seb/exams/${examId}/check`).set('Authorization', `Bearer ${candidate}`)
      .set('X-Siege-Seb-Url', 'http://evil.test/exam')
      .set('X-Siege-Seb-ConfigKey', computeRequestHash('http://evil.test/exam', configKey));
    expect(foreign.body.data.verified).toBe(false);
  });

  it('accepts a registered Browser Exam Key via X-SafeExamBrowser-RequestHash', async () => {
    const bek = crypto.randomBytes(32).toString('hex');
    const upd = await request(app).put(`/api/exams/${examId}`).set('Authorization', `Bearer ${recruiter}`)
      .send({ settings: { seb: { mode: 'required', browserExamKeys: [bek] } } });
    expect(upd.status).toBe(200);
    expect(upd.body.data.exam.settings.seb.quitPasswordHash).toBeDefined(); // kept across updates
    const url = `http://exam.test:3000/api/seb/exams/${examId}/check`;
    const res = await request(app).get(`/api/seb/exams/${examId}/check`).set('Authorization', `Bearer ${candidate}`)
      .set('X-SafeExamBrowser-RequestHash', computeRequestHash(url, bek));
    expect(res.body.data).toMatchObject({ verified: true, method: 'header-browser-exam-key' });
  });
});
