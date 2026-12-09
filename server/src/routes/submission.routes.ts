// ============================================
// SIEGE Server — Submission Routes
// ============================================

import { Router, Response } from 'express';
import { body } from 'express-validator';
import { Submission } from '../models/Submission.js';
import { Session } from '../models/Session.js';
import { authenticate, authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { asyncHandler, AppError } from '../middleware/errorHandler.js';
import type { AuthenticatedRequest } from '../types/index.js';
import { Exam } from '../models/Exam.js';
import { enforceSeb } from '../services/seb/config.js';
import { gradeCode } from '../services/sandbox/grader.js';
import { sandboxLimiter } from '../middleware/rateLimiter.js';
import type { Language } from '../services/sandbox/runner.js';

/** Load the candidate's active session and its exam, enforcing SEB. */
async function activeSessionAndExam(req: AuthenticatedRequest, sessionId: string) {
  const session = await Session.findOne({
    _id: sessionId,
    candidateId: req.user!.userId,
    status: { $in: ['active', 'flagged'] },
  });
  if (!session) {
    throw new AppError('Active session not found', 404);
  }
  const exam = await Exam.findById(session.examId);
  if (!exam) {
    throw new AppError('Exam not found', 404);
  }
  enforceSeb(req, exam);
  return { session, exam };
}

const router = Router();

// ============================================
// POST /api/submissions — Auto-save Answer (candidate)
// ============================================

router.post(
  '/',
  authenticate,
  authorize('candidate'),
  validate([
    body('sessionId').notEmpty().withMessage('sessionId is required'),
    body('questionId').notEmpty().withMessage('questionId is required'),
    body('code').optional().isString().isLength({ max: 100_000 }),
    body('language').optional().isIn(['javascript', 'python']),
    body('selectedOption').optional().isInt({ min: 0, max: 20 }),
  ]),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { sessionId, questionId, code, selectedOption, language } = req.body;

    // Verify session belongs to the candidate and is active (and SEB, if required)
    const { exam } = await activeSessionAndExam(req, sessionId);
    if (!exam.questions.some((q) => q._id.toString() === String(questionId))) {
      throw new AppError('Question not found in this exam', 404);
    }

    // Upsert: create or update the submission for this question
    const submission = await Submission.findOneAndUpdate(
      { sessionId, questionId },
      {
        sessionId,
        questionId,
        code,
        selectedOption,
        ...(language && { language }),
        submittedAt: new Date(),
      },
      {
        new: true,
        upsert: true,
        runValidators: true,
      }
    );

    res.status(200).json({
      success: true,
      data: { submission },
    });
  })
);

// ============================================
// POST /api/submissions/run — Run code against visible tests (candidate)
// ============================================
// Hidden tests are never run here; they are only used at submit time.

router.post(
  '/run',
  sandboxLimiter,
  authenticate,
  authorize('candidate'),
  validate([
    body('sessionId').notEmpty().withMessage('sessionId is required'),
    body('questionId').notEmpty().withMessage('questionId is required'),
    body('language').isIn(['javascript', 'python']).withMessage('language must be javascript or python'),
    body('code').isString().isLength({ min: 1, max: 100_000 }).withMessage('code is required'),
  ]),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { sessionId, questionId, language, code } = req.body;
    const { exam } = await activeSessionAndExam(req, sessionId);
    const question = exam.questions.find((q) => q._id.toString() === String(questionId));
    if (!question || question.type !== 'coding') {
      throw new AppError('Coding question not found in this exam', 404);
    }
    const allowed = question.languages?.length ? question.languages : ['javascript', 'python'];
    if (!allowed.includes(language)) {
      throw new AppError(`Language ${language} is not allowed for this question`, 400);
    }

    const result = await gradeCode({
      language: language as Language,
      code,
      testCases: question.testCases ?? [],
      points: question.points,
      includeHidden: false,
    });

    res.status(200).json({
      success: true,
      data: {
        passedCount: result.passedCount,
        totalCount: result.totalCount,
        results: result.results,
        hiddenTestCount: (question.testCases ?? []).filter((t) => t.isHidden).length,
      },
    });
  })
);

// ============================================
// GET /api/submissions/:sessionId — Get Session Submissions (recruiter/admin)
// ============================================

router.get(
  '/:sessionId',
  authenticate,
  authorize('recruiter', 'admin'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { sessionId } = req.params;

    // Verify the session's exam belongs to this recruiter
    const session = await Session.findById(sessionId).populate({
      path: 'examId',
      select: 'createdBy title',
    });

    if (!session) {
      throw new AppError('Session not found', 404);
    }

    const exam = session.examId as unknown as { createdBy: string; title: string };
    if (req.user!.role !== 'admin' && exam.createdBy.toString() !== req.user!.userId) {
      throw new AppError('Unauthorized: you do not own this exam', 403);
    }

    const submissions = await Submission.find({ sessionId })
      .sort({ submittedAt: 1 });

    res.status(200).json({
      success: true,
      data: {
        submissions,
        count: submissions.length,
      },
    });
  })
);

export default router;
