// ============================================
// SIEGE Server — Rate Limiters
// ============================================
// Limits are configurable through env. The general limit
// must comfortably cover one candidate's exam traffic
// (telemetry every 10 s, heartbeat every 30 s, autosave,
// code runs), so telemetry has its own limiter and is
// excluded from the general one.
// ============================================

import rateLimit from 'express-rate-limit';
import { env } from '../config/env.js';

const skipInTests = () => env.IS_TEST;

/**
 * Auth endpoints, keyed by IP + email to slow down brute force.
 */
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: env.RATE_LIMIT_AUTH,
  skip: skipInTests,
  keyGenerator: (req) => {
    const ip = req.ip || req.socket.remoteAddress || 'unknown';
    const email = req.body?.email ? String(req.body.email).toLowerCase() : 'no-email';
    return `${ip}_${email}`;
  },
  message: {
    success: false,
    error: { message: 'Too many authentication attempts. Try again in 15 minutes.' },
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Telemetry endpoint: 20 requests per 10 seconds per IP.
 */
export const telemetryLimiter = rateLimit({
  windowMs: 10 * 1000,
  max: 20,
  skip: skipInTests,
  message: {
    success: false,
    error: { message: 'Too many telemetry requests. Slow down.' },
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * Code execution: 30 runs per minute per IP (each run spawns processes).
 */
export const sandboxLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  skip: skipInTests,
  message: {
    success: false,
    error: { message: 'Too many code runs. Wait a moment and try again.' },
  },
  standardHeaders: true,
  legacyHeaders: false,
});

/**
 * General API limit (telemetry is excluded; it has its own limiter).
 */
export const generalLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: env.RATE_LIMIT_GENERAL,
  skip: (req) => skipInTests() || req.path.startsWith('/telemetry'),
  message: {
    success: false,
    error: { message: 'Too many requests. Try again later.' },
  },
  standardHeaders: true,
  legacyHeaders: false,
});
