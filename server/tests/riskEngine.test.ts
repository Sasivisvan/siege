import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { recalculateSessionRisk } from '../src/services/riskEngine.js';
import { TelemetryEvent } from '../src/models/TelemetryEvent.js';
import { Session } from '../src/models/Session.js';

let mongoServer: MongoMemoryServer;

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongoServer.stop();
});

afterEach(async () => {
  await TelemetryEvent.deleteMany({});
  await Session.deleteMany({});
});

async function newSession() {
  return Session.create({
    examId: new mongoose.Types.ObjectId(),
    candidateId: new mongoose.Types.ObjectId(),
    hmacSecret: 'secret',
  });
}

async function addEvents(session: any, events: Array<{ eventType: string; metadata?: Record<string, unknown> }>) {
  await TelemetryEvent.insertMany(
    events.map((e, i) => ({
      sessionId: session._id, candidateId: session.candidateId, examId: session.examId,
      timestamp: 1_000 + i, eventType: e.eventType, metadata: e.metadata ?? {},
    }))
  );
}

describe('recalculateSessionRisk', () => {
  it('returns 0 / clean for a session without events', async () => {
    const session = await newSession();
    const result = await recalculateSessionRisk(session._id.toString());
    expect(result.totalRisk).toBe(0);
    expect(result.level).toBe('clean');
    expect(result.breakdown).toHaveLength(0);
    expect(result.explanation).toContain('Clean');
  });

  it('saturates repeated tab switches below the TAB_SWITCH cap', async () => {
    const session = await newSession();
    await addEvents(session, Array.from({ length: 12 }, () => ({ eventType: 'TAB_SWITCH' })));
    const result = await recalculateSessionRisk(session._id.toString());
    expect(result.totalRisk).toBeGreaterThan(40);
    expect(result.totalRisk).toBeLessThanOrEqual(45);
    expect(result.breakdown[0].count).toBe(12);
    expect(result.explanation).toContain('switched away from the exam 12 times');
  });

  it('flags the session for review without ending it', async () => {
    const session = await newSession();
    await addEvents(session, [
      { eventType: 'PHONE_DETECTED', metadata: { confidence: 0.8 } },
      { eventType: 'MULTIPLE_FACES', metadata: { durationMs: 15_000 } },
    ]);
    const result = await recalculateSessionRisk(session._id.toString());
    expect(result.flagged).toBe(true);
    const updated = await Session.findById(session._id);
    expect(updated!.isFlagged).toBe(true);
    expect(updated!.status).toBe('active');
    expect(updated!.riskScore).toBe(result.totalRisk);
    expect(updated!.riskLevel).toBe(result.level);
  });

  it('ignores informational events', async () => {
    const session = await newSession();
    await addEvents(session, [{ eventType: 'HEARTBEAT' }, { eventType: 'SEB_VERIFIED' }]);
    const result = await recalculateSessionRisk(session._id.toString());
    expect(result.totalRisk).toBe(0);
  });
});
