// ============================================
// SIEGE Server — Express Application
// ============================================
// Builds the Express app (middleware + routes) without
// starting it, so tests can drive it with supertest.
// ============================================

import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';

import { env } from './config/env.js';
import { globalErrorHandler, AppError } from './middleware/errorHandler.js';
import { generalLimiter } from './middleware/rateLimiter.js';

// Route imports (uncomment as phases are built)
import authRoutes from './routes/auth.routes.js';
import examRoutes from './routes/exam.routes.js';
import telemetryRoutes from './routes/telemetry.routes.js';
import submissionRoutes from './routes/submission.routes.js';
import sessionRoutes from './routes/session.routes.js';
import analyticsRoutes from './routes/analytics.routes.js';
import classroomRoutes from './routes/classroom.routes.js';
import profileRoutes from './routes/profile.routes.js';
import documentRoutes from './routes/document.routes.js';
import sebRoutes from './routes/seb.routes.js';
import path from 'path';


// ============================================
// Create Express App
// ============================================

const app = express();

// Trust reverse proxy (required for express-rate-limit when behind Vercel/Nginx/etc)
app.set('trust proxy', 1);

// ============================================
// Global Middleware
// ============================================

// Security headers
app.use(helmet());

// CORS — allow requests from the frontend
app.use(cors({
  origin: env.CORS_ORIGIN,
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
  allowedHeaders: [
    'Content-Type', 'Authorization', 'X-HMAC-Signature',
    'X-SafeExamBrowser-ConfigKeyHash', 'X-SafeExamBrowser-RequestHash',
    'X-Siege-Seb-Url', 'X-Siege-Seb-ConfigKey', 'X-Siege-Seb-BrowserExamKey',
  ],
}));

// Body parsing — capture raw body for HMAC verification
app.use(express.json({
  limit: '10mb',
  verify: (req: any, _res, buf) => {
    req.rawBody = buf;
  },
}));
app.use(express.urlencoded({ extended: true }));

// Request logging
if (env.IS_PRODUCTION) {
  app.use(morgan('combined'));
} else if (!env.IS_TEST) {
  app.use(morgan('dev'));
}

// Static Files — Serve uploads
app.use('/uploads', express.static(path.join(process.cwd(), 'uploads')));

// ============================================
// Health Check
// ============================================

app.get('/api/health', (_req, res) => {
  res.status(200).json({
    success: true,
    message: 'SIEGE server is running',
    environment: env.NODE_ENV,
    timestamp: new Date().toISOString(),
  });
});

// ============================================
// API Routes
// ============================================

app.use('/api', generalLimiter);

app.use('/api/auth', authRoutes);
app.use('/api/exams', examRoutes);
app.use('/api/telemetry', telemetryRoutes);
app.use('/api/submissions', submissionRoutes);
app.use('/api/sessions', sessionRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/classrooms', classroomRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/documents', documentRoutes);
app.use('/api/seb', sebRoutes);

// ============================================
// 404 Handler (must be after all routes)
// ============================================

app.use((_req, _res, next) => {
  next(new AppError('Route not found', 404));
});

// ============================================
// Global Error Handler (must be LAST)
// ============================================

app.use(globalErrorHandler);

export default app;
