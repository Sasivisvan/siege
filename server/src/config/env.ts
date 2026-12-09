// ============================================
// SIEGE Server — Environment Configuration
// ============================================
// Loads and validates environment variables.
// In production every secret is required. In development
// and test, safe local defaults let `npm run dev` work
// without a .env file.
// ============================================

import dotenv from 'dotenv';

// Load .env from the current working directory (server/), then the repo root.
dotenv.config();
dotenv.config({ path: '../.env' });

const NODE_ENV = process.env.NODE_ENV || 'development';
const IS_PRODUCTION = NODE_ENV === 'production';

/**
 * Require an environment variable in production; fall back to a
 * clearly-labelled development default elsewhere.
 */
function requireEnv(key: string, devDefault?: string): string {
  const value = process.env[key];
  if (value) return value;
  if (!IS_PRODUCTION && devDefault !== undefined) return devDefault;
  throw new Error(
    `❌ Missing required environment variable: ${key}\n` +
    `   Copy .env.example to .env and fill in the values.`
  );
}

function intEnv(key: string, fallback: number): number {
  const v = parseInt(process.env[key] || '', 10);
  return Number.isFinite(v) ? v : fallback;
}

export const env = {
  // Server
  PORT: intEnv('PORT', 5000),
  NODE_ENV,
  IS_PRODUCTION,
  IS_TEST: NODE_ENV === 'test',

  // Database. "memory" starts an in-process MongoDB (dev/demo only).
  MONGODB_URI: requireEnv('MONGODB_URI', 'memory'),

  // Authentication
  JWT_SECRET: requireEnv('JWT_SECRET', 'dev-only-jwt-secret-change-me'),
  JWT_EXPIRES_IN: process.env.JWT_EXPIRES_IN || '7d',

  // HMAC (Telemetry Security)
  HMAC_SECRET: requireEnv('HMAC_SECRET', 'dev-only-hmac-secret'),

  // CORS
  CORS_ORIGIN: process.env.CORS_ORIGIN || 'http://localhost:3000',

  // Public origin the candidate's browser (or Safe Exam Browser) sees, e.g.
  // http://localhost:3000. Used to build SEB start/quit URLs and to rebuild
  // the absolute request URL that SEB hashes into its request headers.
  PUBLIC_BASE_URL: (process.env.PUBLIC_BASE_URL || process.env.CORS_ORIGIN || 'http://localhost:3000').replace(/\/+$/, ''),

  // Rate limits (requests per window, per IP)
  RATE_LIMIT_GENERAL: intEnv('RATE_LIMIT_GENERAL', 1000),
  RATE_LIMIT_AUTH: intEnv('RATE_LIMIT_AUTH', 20),

  // Code sandbox
  SANDBOX_TIMEOUT_MS: intEnv('SANDBOX_TIMEOUT_MS', 3000),
  SANDBOX_MEMORY_MB: intEnv('SANDBOX_MEMORY_MB', 128),
  SANDBOX_MAX_PARALLEL: intEnv('SANDBOX_MAX_PARALLEL', 2),
  PYTHON_BIN: process.env.PYTHON_BIN || 'python3',
} as const;
