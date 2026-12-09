// ============================================
// SIEGE Server — Exam Model
// ============================================

import mongoose, { Schema, Document } from 'mongoose';

// --- Subdocument: Test Case ---

const testCaseSchema = new Schema(
  {
    input: { type: String, required: true },
    expectedOutput: { type: String, required: true },
    isHidden: { type: Boolean, default: false },
  },
  { _id: false }
);

// --- Subdocument: Question ---

const questionSchema = new Schema(
  {
    type: {
      type: String,
      enum: ['coding', 'mcq', 'aptitude', 'theoretical'],
      required: true,
    },
    title: { type: String, required: true, trim: true },
    description: { type: String, required: true },
    topic: { type: String, trim: true, default: 'General' },
    difficulty: { type: String, enum: ['easy', 'medium', 'hard'], default: 'medium' },
    options: [{ type: String }],          // For MCQ/aptitude
    correctOption: { type: Number },       // Index of correct option
    testCases: [testCaseSchema],           // For coding
    rubric: { type: String },              // For theoretical questions (grading criteria)
    languages: {                           // For coding: languages the candidate may use
      type: [{ type: String, enum: ['javascript', 'python'] }],
      default: undefined,
    },
    starterCode: { type: Schema.Types.Mixed }, // For coding: { javascript?: string, python?: string }
    points: { type: Number, required: true, min: 1 },
    timeLimit: { type: Number },           // Per-question time limit (seconds)
  },
  { _id: true }
);

// --- Subdocument: Safe Exam Browser settings ---

const sebSettingsSchema = new Schema(
  {
    // off: normal browser only; optional: SEB verified when present, absence is
    // a (small) risk factor; required: exam API refuses requests without valid
    // SEB keys.
    mode: { type: String, enum: ['off', 'optional', 'required'], default: 'off' },
    // SHA-256 hex of the quit password, exactly as SEB's hashedQuitPassword key.
    quitPasswordHash: { type: String },
    // Extra URL filter "allow" expressions (SEB wildcard syntax).
    allowedUrls: { type: [String], default: [] },
    // Browser Exam Keys copied from SEB (one per SEB version/platform). Used to
    // validate X-SafeExamBrowser-RequestHash.
    browserExamKeys: { type: [String], default: [] },
    // Config Key of the .seb file the server generated for this exam.
    configKey: { type: String },
  },
  { _id: false }
);

// --- Subdocument: Exam Settings ---

const examSettingsSchema = new Schema(
  {
    webcamRequired: { type: Boolean, default: true },
    fullscreenRequired: { type: Boolean, default: true },
    copyPasteBlocked: { type: Boolean, default: true },
    tabSwitchLimit: { type: Number, default: 3 },
    randomizeQuestions: { type: Boolean, default: false },
    showRiskToCandidate: { type: Boolean, default: false },
    seb: { type: sebSettingsSchema, default: () => ({}) },
  },
  { _id: false }
);

// --- Main Document: Exam ---

export interface IExamDocument extends Document {
  title: string;
  description: string;
  questions: Array<{
    _id: mongoose.Types.ObjectId;
    type: 'coding' | 'mcq' | 'aptitude' | 'theoretical';
    title: string;
    description: string;
    topic?: string;
    difficulty?: 'easy' | 'medium' | 'hard';
    options?: string[];
    correctOption?: number;
    testCases?: Array<{
      input: string;
      expectedOutput: string;
      isHidden: boolean;
    }>;
    rubric?: string;
    languages?: string[];
    starterCode?: Record<string, string>;
    points: number;
    timeLimit?: number;
  }>;
  duration: number;
  createdBy: mongoose.Types.ObjectId;
  settings: {
    webcamRequired: boolean;
    fullscreenRequired: boolean;
    copyPasteBlocked: boolean;
    tabSwitchLimit: number;
    randomizeQuestions: boolean;
    showRiskToCandidate: boolean;
    seb: {
      mode: 'off' | 'optional' | 'required';
      quitPasswordHash?: string;
      allowedUrls: string[];
      browserExamKeys: string[];
      configKey?: string;
    };
  };
  scheduledStart?: Date;
  scheduledEnd?: Date;
  isPublished: boolean;
  attachments: mongoose.Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

const examSchema = new Schema<IExamDocument>(
  {
    title: {
      type: String,
      required: [true, 'Exam title is required'],
      trim: true,
    },
    description: {
      type: String,
      required: [true, 'Exam description is required'],
    },
    questions: {
      type: [questionSchema],
      validate: {
        validator: (v: unknown[]) => v.length > 0,
        message: 'Exam must have at least one question',
      },
    },
    duration: {
      type: Number,
      required: [true, 'Exam duration is required'],
      min: [1, 'Duration must be at least 1 minute'],
    },
    createdBy: {
      type: Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    settings: {
      type: examSettingsSchema,
      default: () => ({}),
    },
    scheduledStart: {
      type: Date,
    },
    scheduledEnd: {
      type: Date,
    },
    isPublished: {
      type: Boolean,
      default: false,
    },
    attachments: [
      {
        type: Schema.Types.ObjectId,
        ref: 'Document',
      },
    ],
  },
  {
    timestamps: true,
  }
);

// --- JSON Transform ---

examSchema.set('toJSON', {
  transform: (_doc: any, ret: any) => {
    ret.id = ret._id;
    delete ret._id;
    delete ret.__v;
    return ret;
  },
});

export const Exam = mongoose.model<IExamDocument>('Exam', examSchema);
