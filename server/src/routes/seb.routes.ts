// ============================================
// SIEGE Server — Safe Exam Browser routes
// ============================================
// GET /api/seb/exams/:examId/config.seb   .seb file (plist XML)
// GET /api/seb/exams/:examId/info         launch links (+ Config Key for owners)
// GET /api/seb/exams/:examId/check        validate this request's SEB keys
// ============================================

import { Router, Request, Response } from 'express';
import mongoose from 'mongoose';
import { Exam } from '../models/Exam.js';
import { authenticate } from '../middleware/auth.js';
import { asyncHandler, AppError } from '../middleware/errorHandler.js';
import { checkSeb, examConfigKey, examSebFile, sebUrls, sebModeOf } from '../services/seb/config.js';
import type { AuthenticatedRequest } from '../types/index.js';

const router = Router();

async function loadSebExam(examId: string) {
  if (!mongoose.isValidObjectId(examId)) throw new AppError('Exam not found', 404);
  const exam = await Exam.findById(examId).select('title settings createdBy isPublished');
  if (!exam || sebModeOf(exam) === 'off') {
    throw new AppError('Safe Exam Browser is not enabled for this exam', 404);
  }
  return exam;
}

/**
 * The .seb configuration. Public on purpose: Safe Exam Browser downloads it
 * through a seb:// or sebs:// link without the candidate's login token. It
 * contains no secrets beyond what every .seb file carries (start/quit URLs,
 * URL filter, SHA-256 of the quit password); candidates log in inside SEB.
 */
router.get(
  '/exams/:examId/config.seb',
  asyncHandler(async (req: Request, res: Response) => {
    const exam = await loadSebExam(req.params.examId);
    const xml = examSebFile(exam);
    res.setHeader('Content-Type', 'application/seb');
    res.setHeader('Content-Disposition', `attachment; filename="siege-exam-${exam._id}.seb"`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Siege-Config-Key', examConfigKey(exam));
    res.status(200).send(xml);
  })
);

router.get(
  '/exams/:examId/info',
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const exam = await loadSebExam(req.params.examId);
    const isOwner = req.user!.role === 'admin' || exam.createdBy.toString() === req.user!.userId;
    res.status(200).json({
      success: true,
      data: {
        mode: sebModeOf(exam),
        ...sebUrls(String(exam._id)),
        ...(isOwner && {
          configKey: examConfigKey(exam),
          browserExamKeys: exam.settings.seb.browserExamKeys ?? [],
        }),
      },
    });
  })
);

router.get(
  '/exams/:examId/check',
  authenticate,
  asyncHandler(async (req: AuthenticatedRequest, res: Response) => {
    const exam = await loadSebExam(req.params.examId);
    const check = checkSeb(req, exam);
    res.status(200).json({ success: true, data: { ...check, ...sebUrls(String(exam._id)) } });
  })
);

export default router;
