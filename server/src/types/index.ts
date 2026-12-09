// ============================================
// SIEGE Server — TypeScript Type Definitions
// ============================================
// Server-specific types + shared contract types.
// Copied from shared/types/index.ts with additions.
// ============================================

import { Request } from 'express';

// ================================================
// Shared Contract Types (from shared/types/index.ts)
// ================================================

// --- User & Auth ---

export type UserRole = 'candidate' | 'recruiter' | 'admin';

export interface IUser {
  id: string;
  email: string;
  name: string;
  password: string;
  role: UserRole;
  createdAt: Date;
}

export interface AuthResponse {
  token: string;
  user: Omit<IUser, 'password'>;
}

// --- Exam ---

export type QuestionType = 'coding' | 'mcq' | 'aptitude';

export interface ITestCase {
  input: string;
  expectedOutput: string;
  isHidden: boolean;
}

export interface IQuestion {
  id?: string;
  type: QuestionType;
  title: string;
  description: string;
  options?: string[];
  correctOption?: number;
  testCases?: ITestCase[];
  points: number;
  timeLimit?: number;
}

export interface IExamSettings {
  webcamRequired: boolean;
  fullscreenRequired: boolean;
  copyPasteBlocked: boolean;
  tabSwitchLimit: number;
  randomizeQuestions: boolean;
  showRiskToCandidate: boolean;
}

export interface IExam {
  id: string;
  title: string;
  description: string;
  questions: IQuestion[];
  duration: number;
  createdBy: string;
  settings: IExamSettings;
  createdAt: Date;
}

// --- Session ---

export type SessionStatus = 'active' | 'completed' | 'locked' | 'flagged';

export interface ISession {
  id: string;
  examId: string;
  candidateId: string;
  startedAt: Date;
  endedAt?: Date;
  status: SessionStatus;
  riskScore: number;
  lastHeartbeat: Date;
  hmacSecret: string;
}

// --- Telemetry ---

export type TelemetryEventType = string; // see ai/risk-engine/weights.ts (KNOWN_EVENT_TYPES)

export interface ITelemetryEvent {
  sessionId: string;
  candidateId: string;
  examId: string;
  timestamp: number;
  eventType: TelemetryEventType;
  metadata: Record<string, unknown>;
  questionIndex?: number;
}

export interface TelemetryBatch {
  sessionId: string;
  events: ITelemetryEvent[];
}

export interface TelemetryResponse {
  received: number;
  sessionRisk: number;
}

// --- Risk ---

export type { RiskBreakdownV3 as RiskBreakdown } from '../../../ai/risk-engine/index.js';
import type { RiskBreakdownV3, RiskLevelV3, EvidenceQuality } from '../../../ai/risk-engine/index.js';

export interface RiskScore {
  sessionId: string;
  totalRisk: number;
  level: RiskLevelV3;
  flagged: boolean;
  breakdown: RiskBreakdownV3[];
  evidenceQuality: EvidenceQuality;
  explanation: string;
  lastUpdated: number;
}

// --- Submission ---

export interface IPlagiarismDetail {
  otherSubmissionId: string;
  otherCandidateId: string;
  quickScore: number;
  fingerprintScore: number;
  structuralScore: number;
  finalScore: number;
  matchedRegions: Array<{ startLine: number; endLine: number }>;
}

export interface ISubmission {
  id: string;
  sessionId: string;
  questionId: string;
  code?: string;
  selectedOption?: number;
  submittedAt: Date;
  score?: number;
  plagiarismScore?: number;
  plagiarismDetails?: IPlagiarismDetail[];
}

// ================================================
// Server-Specific Types
// ================================================

/**
 * JWT payload structure.
 */
export interface JwtPayload {
  userId: string;
  email: string;
  role: UserRole;
}

/**
 * Express Request with authenticated user attached.
 */
export interface AuthenticatedRequest extends Request {
  user?: JwtPayload;
}

// --- Risk Weights ---

export { RISK_WEIGHTS, RISK_SIGNALS, RISK_BANDS, RISK_SIGNALS_V3, RISK_BANDS_V3 } from '../../../ai/risk-engine/index.js';
export type { RiskWeight } from '../../../ai/risk-engine/index.js';

/** Backwards-compatible thresholds (used by analytics). */
export const RISK_THRESHOLDS = {
  LOW: 20,
  MEDIUM: 40,
  HIGH: 60,
  CRITICAL: 80,
} as const;

// --- Timing Constants ---

// Browsers throttle timers in background tabs, so allow ~3 missed beats.
export const HEARTBEAT_TIMEOUT_MS = 90_000;  // 90 seconds
export const HEARTBEAT_CHECK_INTERVAL_MS = 15_000; // Check every 15 seconds
