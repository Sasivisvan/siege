// ============================================
// SIEGE Server — Exam Service
// ============================================
// Business logic for exam lifecycle management.
// ============================================

import crypto from 'crypto';
import { Exam, IExamDocument } from '../models/Exam.js';
import { Session } from '../models/Session.js';
import { Submission } from '../models/Submission.js';
import { AppError } from '../middleware/errorHandler.js';
import { recalculateSkillProfile } from './skillProfiler.js';
import { TelemetryEvent } from '../models/TelemetryEvent.js';
import { Classroom } from '../models/Classroom.js';
import { gradeCode } from './sandbox/grader.js';
import type { Language } from './sandbox/runner.js';
import type { SebCheck } from './seb/config.js';
import { recalculateSessionRisk } from './riskEngine.js';

/**
 * Candidates may only open an exam that is published (or attached to one of
 * their classrooms) and inside its scheduled window.
 */
export async function assertCandidateCanAccess(exam: IExamDocument, candidateId: string): Promise<void> {
  const inClassroom = await Classroom.exists({ exams: exam._id, students: candidateId });
  if (!exam.isPublished && !inClassroom) {
    throw new AppError('Exam not found', 404);
  }
  const now = Date.now();
  if (exam.scheduledStart && now < exam.scheduledStart.getTime()) {
    throw new AppError(`This exam opens at ${exam.scheduledStart.toISOString()}`, 403, 'EXAM_NOT_OPEN');
  }
  if (exam.scheduledEnd && now > exam.scheduledEnd.getTime()) {
    throw new AppError('This exam has closed', 403, 'EXAM_CLOSED');
  }
}

/** Remove SEB secrets and answers from an exam before sending it to a candidate. */
export function publicSebSettings(exam: IExamDocument) {
  return { mode: exam.settings?.seb?.mode ?? 'off' };
}

/**
 * Fisher-Yates shuffle for randomizing question order.
 */
function shuffleArray<T>(array: T[]): T[] {
  const shuffled = [...array];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

/**
 * Start an exam session for a candidate.
 * Creates a session, generates per-session HMAC secret,
 * and returns the exam data (with randomized questions if enabled).
 */
export async function startExamSession(
  examId: string,
  candidateId: string,
  sebCheck?: SebCheck,
  preloadedExam?: IExamDocument
) {
  // Find the exam
  const exam = preloadedExam ?? (await Exam.findById(examId));
  if (!exam) {
    throw new AppError('Exam not found', 404);
  }
  await assertCandidateCanAccess(exam, candidateId);

  // Check if candidate already has a session for this exam
  let session: any = await Session.findOne({
    examId,
    candidateId,
  }).select('+hmacSecret');

  if (session) {
    if (session.status === 'active') {
      // Resume the existing active session
      // (Do not throw an error, we will just return the existing session data below)
    } else {
      throw new AppError(`You cannot start this exam because your session is ${session.status}`, 409);
    }
  } else {
    // Generate per-session HMAC secret
    const hmacSecret = crypto.randomBytes(32).toString('hex');

    try {
      // Create session
      session = await Session.create({
        examId,
        candidateId,
        hmacSecret,
        lastHeartbeat: new Date(),
      });
    } catch (error: any) {
      if (error.code === 11000) {
        // Race condition: another request created the session a millisecond ago!
        // Fallback to retrieving it.
        session = await Session.findOne({ examId, candidateId }).select('+hmacSecret');
        if (!session) throw error; // Should never happen
        if (session.status !== 'active') {
          throw new AppError(`You cannot start this exam because your session is ${session.status}`, 409);
        }
      } else {
        throw error; // Rethrow other errors
      }
    }
  }

  // Record the Safe Exam Browser status for the reviewer and, when SEB was
  // optional and not used, add an explainable risk factor (once per session).
  if (sebCheck && sebCheck.mode !== 'off') {
    const firstCheck = !session.seb?.checkedAt;
    session.seb = {
      mode: sebCheck.mode,
      detected: sebCheck.detected,
      verified: sebCheck.verified,
      method: sebCheck.method,
      version: sebCheck.version,
      checkedAt: new Date(),
    };
    await session.save();
    if (firstCheck && !sebCheck.verified) {
      await TelemetryEvent.create({
        sessionId: session._id,
        candidateId: session.candidateId,
        examId: session.examId,
        timestamp: Date.now(),
        eventType: sebCheck.invalid ? 'SEB_INVALID' : 'SEB_ABSENT',
        metadata: { mode: sebCheck.mode, detected: sebCheck.detected },
      });
      await recalculateSessionRisk(session._id.toString());
    } else if (firstCheck && sebCheck.verified) {
      await TelemetryEvent.create({
        sessionId: session._id,
        candidateId: session.candidateId,
        examId: session.examId,
        timestamp: Date.now(),
        eventType: 'SEB_VERIFIED',
        metadata: { method: sebCheck.method, version: sebCheck.version },
      });
    }
  }

  // Prepare exam data for the candidate
  let questions = exam.questions.map((q) => {
    const questionData: Record<string, unknown> = {
      id: q._id,
      type: q.type,
      title: q.title,
      description: q.description,
      points: q.points,
      timeLimit: q.timeLimit,
      topic: q.topic,
      difficulty: q.difficulty,
    };

    if (q.type === 'coding') {
      questionData.languages = q.languages?.length ? q.languages : ['javascript', 'python'];
      questionData.starterCode = q.starterCode ?? {};
      questionData.hiddenTestCount = (q.testCases ?? []).filter((tc) => tc.isHidden).length;
    }

    // Include options for MCQ/aptitude (but NOT the correct answer)
    if (q.options && q.options.length && q.type !== 'coding') {
      questionData.options = q.options;
    }

    // Include visible test cases only for coding questions
    if (q.type === 'coding' && q.testCases) {
      questionData.testCases = q.testCases
        .filter((tc) => !tc.isHidden)
        .map((tc) => ({ input: tc.input, expectedOutput: tc.expectedOutput }));
    }

    return questionData;
  });

  // Randomize if setting enabled
  if (exam.settings.randomizeQuestions) {
    questions = shuffleArray(questions);
  }

  return {
    sessionId: session._id.toString(),
    hmacSecret: session.hmacSecret, // Send secret to client for telemetry signing
    exam: {
      id: exam._id,
      title: exam.title,
      description: exam.description,
      duration: exam.duration,
      settings: {
        webcamRequired: exam.settings.webcamRequired,
        fullscreenRequired: exam.settings.fullscreenRequired,
        copyPasteBlocked: exam.settings.copyPasteBlocked,
        tabSwitchLimit: exam.settings.tabSwitchLimit,
        showRiskToCandidate: exam.settings.showRiskToCandidate,
        seb: publicSebSettings(exam),
      },
      startedAt: session.startedAt,
      sebStatus: session.seb ?? null,
      questions,
    },
  };
}

/**
 * Submit/complete an exam session.
 */
export async function submitExamSession(
  sessionId: string,
  candidateId: string
) {
  const session = await Session.findOne({ _id: sessionId, candidateId });

  if (!session) {
    throw new AppError('Session not found', 404);
  }

  // 'flagged' is a legacy status from v1 (flagging no longer blocks submission)
  if (session.status !== 'active' && session.status !== 'flagged') {
    throw new AppError(`Session is already ${session.status}`, 400);
  }

  // 1. Grade: MCQ/aptitude by answer key, coding by running every test case
  //    (hidden ones included) in the sandbox, with partial credit.
  const exam = await Exam.findById(session.examId);
  let total = 0;
  let max = 0;
  if (exam) {
    const submissions = await Submission.find({ sessionId: session._id });
    for (const question of exam.questions) {
      max += question.points;
      const sub = submissions.find(s => s.questionId.toString() === question._id.toString());
      if (!sub) continue;
      let score = 0;
      if (question.type === 'mcq' || question.type === 'aptitude') {
        score = sub.selectedOption === question.correctOption ? question.points : 0;
      } else if (question.type === 'coding') {
        if (sub.code && sub.code.trim() && question.testCases?.length) {
          const graded = await gradeCode({
            language: (sub.language as Language) ?? 'javascript',
            code: sub.code,
            testCases: question.testCases,
            points: question.points,
            includeHidden: true,
            redactHidden: false, // stored for the reviewer only
          });
          score = graded.score;
          sub.testResults = graded.results;
          sub.passedCount = graded.passedCount;
          sub.totalCount = graded.totalCount;
        }
      }
      sub.score = score;
      total += score;
      await sub.save();
    }
  }
  session.score = Math.round(total * 100) / 100;
  session.maxScore = max;

  session.status = 'completed';
  session.endedAt = new Date();
  await session.save();

  // 2. Recalculate candidate's skill profile
  try {
    await recalculateSkillProfile(candidateId);
  } catch (error) {
    console.error(`Failed to calculate skill profile for candidate ${candidateId}:`, error);
  }

  return session;
}
