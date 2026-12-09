// ============================================
// SIEGE Server — Session (Review) Routes
// ============================================

import { Router, Response } from 'express';
import { Session } from '../models/Session.js';
import { Exam } from '../models/Exam.js';
import { TelemetryEvent } from '../models/TelemetryEvent.js';
import { authenticate, authorize } from '../middleware/auth.js';
import { asyncHandler, AppError } from '../middleware/errorHandler.js';
import { recalculateSessionRisk } from '../services/riskEngine.js';
import type { AuthenticatedRequest } from '../types/index.js';
import { Submission } from '../models/Submission.js';
import { body } from 'express-validator';
import { validate } from '../middleware/validate.js';

/**
 * Verify that the requesting recruiter owns the exam associated with a session.
 * Admins bypass this check.
 */
async function verifySessionOwnership(
  session: { examId: any },
  req: AuthenticatedRequest
): Promise<void> {
  if (req.user!.role === 'admin') return;
  const exam = await Exam.findById(session.examId).select('createdBy').lean();
  if (!exam || exam.createdBy.toString() !== req.user!.userId) {
    throw new AppError('Unauthorized: you do not own this exam', 403);
  }
}

const router = Router();

// ============================================
// GET /api/sessions — List Sessions (recruiter/admin)
// ============================================

router.get(
  '/',
  authenticate,
  authorize('recruiter', 'admin'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { status, minRisk, examId, flagged, decision, page = '1', limit = '20' } = req.query;

    // Build query filter
    const filter: Record<string, unknown> = {};

    if (examId) {
      filter.examId = examId;
    }

    if (status) {
      filter.status = status;
    }

    if (minRisk) {
      filter.riskScore = { $gte: parseInt(minRisk as string, 10) };
    }

    if (flagged === 'true') {
      filter.isFlagged = true;
    }

    if (decision && ['pending', 'cleared', 'confirmed'].includes(String(decision))) {
      filter['review.decision'] = decision;
    }

    // For recruiters, only show sessions for exams they own
    if (req.user!.role === 'recruiter') {
      // We need to find exams owned by this recruiter first
      const { Exam } = await import('../models/Exam.js');
      const ownedExamIds = await Exam.find({ createdBy: req.user!.userId })
        .select('_id')
        .lean();
      const owned = ownedExamIds.map((e) => e._id.toString());
      filter.examId = examId
        ? (owned.includes(String(examId)) ? examId : { $in: [] })
        : { $in: ownedExamIds.map((e) => e._id) };
    }

    const pageNum = Math.max(1, parseInt(page as string, 10));
    const limitNum = Math.min(50, Math.max(1, parseInt(limit as string, 10)));

    const [sessions, total] = await Promise.all([
      Session.find(filter)
        .populate('candidateId', 'name email')
        .populate('examId', 'title')
        .sort({ riskScore: -1 }) // Highest risk first
        .skip((pageNum - 1) * limitNum)
        .limit(limitNum),
      Session.countDocuments(filter),
    ]);

    res.status(200).json({
      success: true,
      data: {
        sessions,
        pagination: {
          page: pageNum,
          limit: limitNum,
          total,
          pages: Math.ceil(total / limitNum),
        },
      },
    });
  })
);

// ============================================
// GET /api/sessions/:sessionId — Full review record
// ============================================
// Everything a reviewer needs on one screen: candidate, exam,
// explainable risk breakdown, SEB status, event timeline and
// graded submissions (with sandbox test results).

router.get(
  '/:sessionId',
  authenticate,
  authorize('recruiter', 'admin'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { sessionId } = req.params;
    const session = await Session.findById(sessionId)
      .populate('candidateId', 'name email')
      .populate('review.reviewerId', 'name email');
    if (!session) {
      throw new AppError('Session not found', 404);
    }
    const exam = await Exam.findById(session.examId).lean();
    if (!exam) {
      throw new AppError('Exam not found', 404);
    }
    if (req.user!.role !== 'admin' && exam.createdBy.toString() !== req.user!.userId) {
      throw new AppError('Unauthorized: you do not own this exam', 403);
    }

    const [risk, events, submissions] = await Promise.all([
      recalculateSessionRisk(sessionId),
      TelemetryEvent.find({ sessionId }).sort({ timestamp: 1 }).limit(2000).lean(),
      Submission.find({ sessionId }).lean(),
    ]);

    const questions = exam.questions.map((q: any) => {
      const sub = submissions.find((s) => s.questionId.toString() === q._id.toString());
      return {
        id: q._id,
        type: q.type,
        title: q.title,
        points: q.points,
        options: q.options,
        correctOption: q.correctOption,
        answer: sub
          ? {
              selectedOption: sub.selectedOption,
              code: sub.code,
              language: sub.language,
              score: sub.score,
              passedCount: sub.passedCount,
              totalCount: sub.totalCount,
              testResults: sub.testResults,
              plagiarismScore: sub.plagiarismScore,
              plagiarismDetails: sub.plagiarismDetails,
            }
          : null,
      };
    });

    const fresh = await Session.findById(sessionId)
      .populate('candidateId', 'name email')
      .populate('review.reviewerId', 'name email');

    res.status(200).json({
      success: true,
      data: {
        session: fresh,
        exam: { id: exam._id, title: exam.title, duration: exam.duration, seb: { mode: exam.settings?.seb?.mode ?? 'off' } },
        risk,
        events: events.map((e: any) => ({
          id: e._id,
          eventType: e.eventType,
          timestamp: e.timestamp,
          metadata: e.metadata,
          questionIndex: e.questionIndex,
        })),
        questions,
      },
    });
  })
);

// ============================================
// PATCH /api/sessions/:sessionId/review — Reviewer decision
// ============================================
// The risk score is advisory; a human records the outcome.

router.patch(
  '/:sessionId/review',
  authenticate,
  authorize('recruiter', 'admin'),
  validate([
    body('decision').isIn(['pending', 'cleared', 'confirmed']).withMessage('decision must be pending, cleared or confirmed'),
    body('notes').optional().isString().isLength({ max: 4000 }),
  ]),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const session = await Session.findById(req.params.sessionId);
    if (!session) {
      throw new AppError('Session not found', 404);
    }
    await verifySessionOwnership(session, req);
    session.review = {
      decision: req.body.decision,
      notes: req.body.notes ?? session.review?.notes,
      reviewerId: req.user!.userId as any,
      reviewedAt: new Date(),
    };
    await session.save();
    res.status(200).json({ success: true, data: { session } });
  })
);

// ============================================
// GET /api/sessions/:sessionId/timeline — Event Timeline
// ============================================

router.get(
  '/:sessionId/timeline',
  authenticate,
  authorize('recruiter', 'admin'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { sessionId } = req.params;

    const session = await Session.findById(sessionId);
    if (!session) {
      throw new AppError('Session not found', 404);
    }

    // Verify ownership: recruiter must own the exam
    await verifySessionOwnership(session, req);

    const events = await TelemetryEvent.find({ sessionId })
      .sort({ timestamp: 1 })
      .lean();

    res.status(200).json({
      success: true,
      data: {
        sessionId,
        candidateId: session.candidateId,
        status: session.status,
        events,
        count: events.length,
      },
    });
  })
);

// ============================================
// GET /api/sessions/:sessionId/risk — Risk Breakdown
// ============================================

router.get(
  '/:sessionId/risk',
  authenticate,
  authorize('recruiter', 'admin'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { sessionId } = req.params;

    const session = await Session.findById(sessionId);
    if (!session) {
      throw new AppError('Session not found', 404);
    }

    // Verify ownership: recruiter must own the exam
    await verifySessionOwnership(session, req);

    // Recalculate fresh risk score
    const riskScore = await recalculateSessionRisk(sessionId);

    res.status(200).json({
      success: true,
      data: riskScore,
    });
  })
);

// ============================================
// PATCH /api/sessions/:sessionId/lock — Lock/Unlock Session
// ============================================

router.patch(
  '/:sessionId/lock',
  authenticate,
  authorize('recruiter', 'admin'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { sessionId } = req.params;
    const { lock } = req.body; // true to lock, false to unlock

    const session = await Session.findById(sessionId);
    if (!session) {
      throw new AppError('Session not found', 404);
    }

    // Verify ownership: recruiter must own the exam
    await verifySessionOwnership(session, req);

    if (lock) {
      session.status = 'locked';
    } else {
      // Unlock → revert to active (only if not completed or flagged)
      if (session.status === 'locked') {
        session.status = 'active';
        session.lastHeartbeat = new Date(); // Reset heartbeat timer
      } else {
        throw new AppError(
          `Cannot unlock a session with status: ${session.status}`,
          400
        );
      }
    }

    await session.save();

    res.status(200).json({
      success: true,
      data: { session },
      message: lock ? 'Session locked' : 'Session unlocked',
    });
  })
);

export default router;
