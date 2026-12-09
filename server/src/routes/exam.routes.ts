// ============================================
// SIEGE Server — Exam Routes
// ============================================

import { Router, Response } from 'express';
import { body } from 'express-validator';
import sanitizeHtml from 'sanitize-html';
import { Exam } from '../models/Exam.js';
import { authenticate, authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { asyncHandler, AppError } from '../middleware/errorHandler.js';
import { startExamSession, submitExamSession, assertCandidateCanAccess } from '../services/examService.js';
import { checkPlagiarism } from '../services/plagiarism.js';
import { Submission } from '../models/Submission.js';
import { Classroom } from '../models/Classroom.js';
import type { AuthenticatedRequest } from '../types/index.js';
import { enforceSeb } from '../services/seb/config.js';
import { sha256Hex } from '../services/seb/keys.js';

/**
 * Normalise the SEB block of exam settings from a recruiter's request:
 * the plain quit password is hashed (SEB's hashedQuitPassword is a SHA-256
 * hex digest) and never stored.
 */
function normaliseSettings(settings: any, previous?: any): any {
  if (!settings || typeof settings !== 'object') return settings;
  const out = { ...settings };
  if (settings.seb && typeof settings.seb === 'object') {
    const prev = previous?.seb ?? {};
    const seb: Record<string, unknown> = {
      mode: ['off', 'optional', 'required'].includes(settings.seb.mode) ? settings.seb.mode : prev.mode ?? 'off',
      allowedUrls: Array.isArray(settings.seb.allowedUrls)
        ? settings.seb.allowedUrls.map(String).filter(Boolean).slice(0, 20)
        : prev.allowedUrls ?? [],
      browserExamKeys: Array.isArray(settings.seb.browserExamKeys)
        ? settings.seb.browserExamKeys.map((k: unknown) => String(k).trim().toLowerCase()).filter((k: string) => /^[0-9a-f]{64}$/.test(k))
        : prev.browserExamKeys ?? [],
      quitPasswordHash: prev.quitPasswordHash,
    };
    if (typeof settings.seb.quitPassword === 'string' && settings.seb.quitPassword) {
      seb.quitPasswordHash = sha256Hex(settings.seb.quitPassword);
    }
    out.seb = seb;
  }
  return out;
}

/** Strip answers, hidden tests and SEB secrets for candidate views. */
function candidateView(exam: any) {
  const json = exam.toJSON();
  json.questions = (json.questions ?? []).map((q: any) => {
    const { correctOption, testCases, rubric, ...rest } = q;
    return {
      ...rest,
      testCases: (testCases ?? []).filter((t: any) => !t.isHidden).map((t: any) => ({ input: t.input, expectedOutput: t.expectedOutput })),
    };
  });
  if (json.settings?.seb) json.settings.seb = { mode: json.settings.seb.mode };
  return json;
}

/** Strip all HTML tags from user-provided text fields to prevent stored XSS */
function sanitizeText(text: string): string {
  return sanitizeHtml(text, { allowedTags: [], allowedAttributes: {} });
}

const router = Router();

// ============================================
// POST /api/exams — Create Exam (recruiter/admin)
// ============================================

router.post(
  '/',
  authenticate,
  authorize('recruiter', 'admin'),
  validate([
    body('title').notEmpty().withMessage('Title is required').trim(),
    body('description').notEmpty().withMessage('Description is required'),
    body('duration').isInt({ min: 1 }).withMessage('Duration must be at least 1 minute'),
    body('questions').isArray({ min: 1 }).withMessage('At least one question is required'),
    body('questions.*.type')
      .isIn(['coding', 'mcq', 'aptitude'])
      .withMessage('Question type must be coding, mcq, or aptitude'),
    body('questions.*.title').notEmpty().withMessage('Question title is required'),
    body('questions.*.description').notEmpty().withMessage('Question description is required'),
    body('questions.*.points').isInt({ min: 1 }).withMessage('Points must be at least 1'),
    body('questions.*.languages').optional().isArray().withMessage('languages must be an array'),
    body('questions.*.languages.*').optional().isIn(['javascript', 'python']).withMessage('Unsupported language'),
    body('questions.*.testCases').optional().isArray({ max: 50 }).withMessage('testCases must be an array (max 50)'),
    body('settings.seb.mode').optional().isIn(['off', 'optional', 'required']).withMessage('SEB mode must be off, optional or required'),
  ]),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const { classroomId, ...examData } = req.body;

    // Optional: if a classroomId is provided, verify the user owns it
    let classroom = null;
    if (classroomId) {
      classroom = await Classroom.findOne({ _id: classroomId, teacher: req.user!.userId });
      if (!classroom) {
        throw new AppError('Classroom not found or unauthorized', 404);
      }
    }

    const exam = await Exam.create({
      ...examData,
      settings: normaliseSettings(examData.settings),
      title: sanitizeText(examData.title),
      description: sanitizeText(examData.description),
      questions: examData.questions?.map((q: any) => ({
        ...q,
        title: sanitizeText(q.title),
        description: sanitizeText(q.description),
      })),
      createdBy: req.user!.userId,
    });

    if (classroom) {
      classroom.exams.push(exam._id as any);
      await classroom.save();
    }

    res.status(201).json({
      success: true,
      data: { exam },
    });
  })
);

// ============================================
// GET /api/exams — List Exams (recruiter/admin)
// ============================================

router.get(
  '/',
  authenticate,
  authorize('recruiter', 'admin'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const exams = await Exam.find({ createdBy: req.user!.userId })
      .select('-questions.correctOption -questions.testCases')
      .sort({ createdAt: -1 });

    res.status(200).json({
      success: true,
      data: { exams, count: exams.length },
    });
  })
);

// ============================================
// GET /api/exams/:examId — Get Exam Details
// ============================================

router.get(
  '/:examId',
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    // Candidates get a stripped version — use projection for defense-in-depth
    if (req.user!.role === 'candidate') {
      const exam = await Exam.findById(req.params.examId);
      if (!exam) {
        throw new AppError('Exam not found', 404);
      }
      await assertCandidateCanAccess(exam, req.user!.userId);
      res.status(200).json({ success: true, data: { exam: candidateView(exam) } });
      return;
    }

    const exam = await Exam.findById(req.params.examId);
    if (!exam) {
      throw new AppError('Exam not found', 404);
    }
    if (req.user!.role !== 'admin' && exam.createdBy.toString() !== req.user!.userId) {
      throw new AppError('Unauthorized: you do not own this exam', 403);
    }

    res.status(200).json({ success: true, data: { exam } });
  })
);

// ============================================
// PUT /api/exams/:examId — Update Exam
// ============================================

router.put(
  '/:examId',
  authenticate,
  authorize('recruiter', 'admin'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    // Whitelist mutable fields to prevent NoSQL injection / field overwrite
    const { title, description, duration, questions, settings, isPublished, scheduledStart, scheduledEnd } = req.body;
    const existing = await Exam.findOne({ _id: req.params.examId, createdBy: req.user!.userId });
    if (!existing) {
      throw new AppError('Exam not found or unauthorized', 404);
    }
    const allowedUpdates: Record<string, unknown> = {};
    if (isPublished !== undefined) allowedUpdates.isPublished = !!isPublished;
    if (scheduledStart !== undefined) allowedUpdates.scheduledStart = scheduledStart || null;
    if (scheduledEnd !== undefined) allowedUpdates.scheduledEnd = scheduledEnd || null;
    if (title !== undefined) allowedUpdates.title = title;
    if (description !== undefined) allowedUpdates.description = description;
    if (duration !== undefined) allowedUpdates.duration = duration;
    if (questions !== undefined) allowedUpdates.questions = questions;
    if (settings !== undefined) {
      allowedUpdates.settings = normaliseSettings(
        { ...existing.toObject().settings, ...settings },
        existing.toObject().settings
      );
    }

    const exam = await Exam.findOneAndUpdate(
      { _id: req.params.examId, createdBy: req.user!.userId },
      { $set: allowedUpdates },
      { new: true, runValidators: true }
    );

    if (!exam) {
      throw new AppError('Exam not found or unauthorized', 404);
    }

    res.status(200).json({ success: true, data: { exam } });
  })
);

// ============================================
// DELETE /api/exams/:examId — Delete Exam
// ============================================

router.delete(
  '/:examId',
  authenticate,
  authorize('recruiter', 'admin'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const exam = await Exam.findOneAndDelete({
      _id: req.params.examId,
      createdBy: req.user!.userId,
    });

    if (!exam) {
      throw new AppError('Exam not found or unauthorized', 404);
    }

    res.status(200).json({ success: true, message: 'Exam deleted' });
  })
);

// ============================================
// POST /api/exams/:examId/start — Start Exam (candidate)
// ============================================

router.post(
  '/:examId/start',
  authenticate,
  authorize('candidate'),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const exam = await Exam.findById(req.params.examId);
    if (!exam) {
      throw new AppError('Exam not found', 404);
    }
    const sebCheck = enforceSeb(req, exam);
    const result = await startExamSession(req.params.examId, req.user!.userId, sebCheck, exam);

    res.status(201).json({
      success: true,
      data: result,
    });
  })
);

// ============================================
// POST /api/exams/:examId/submit — Submit Exam (candidate)
// ============================================

router.post(
  '/:examId/submit',
  authenticate,
  authorize('candidate'),
  validate([
    body('sessionId').notEmpty().withMessage('Session ID is required'),
  ]),
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const exam = await Exam.findById(req.params.examId);
    if (!exam) {
      throw new AppError('Exam not found', 404);
    }
    enforceSeb(req, exam);
    const session = await submitExamSession(
      req.body.sessionId,
      req.user!.userId
    );

    // Trigger async plagiarism check — fire-and-forget with proper error handling
    void (async () => {
      try {
        const submissions = await Submission.find({
          sessionId: session._id,
          code: { $exists: true, $ne: null },
        });

        for (const submission of submissions) {
          await checkPlagiarism(submission._id.toString());
        }
        console.log(`✅ Plagiarism check complete for session ${session._id}`);
      } catch (error) {
        console.error(`❌ Plagiarism check failed for session ${session._id}:`, error);
      }
    })();

    res.status(200).json({
      success: true,
      data: { session },
      message: 'Exam submitted. Plagiarism analysis running in background.',
    });
  })
);

export default router;
