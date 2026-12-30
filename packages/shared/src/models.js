import { STRESS_STATES } from './schemas/stressTest.js';
import { MISTAKE_CATEGORIES } from './schemas/mistake.js';
import mongoose from 'mongoose';
import { SESSION_SITES, SESSION_STATES, MAX_ERROR_LENGTH } from './schemas/session.js';

const sessionSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  site: { type: String, enum: SESSION_SITES, required: true },
  problemId: String,
  language: { type: String, enum: ['C++17'], required: true },
  code: { type: String, required: true },
  input: { type: String, default: '' },
  expected: String,
  output: { type: String, maxlength: 1024 * 1024 },
  status: { type: String, enum: SESSION_STATES, default: 'queued', required: true },
  traceChunkCount: { type: Number, min: 0 },
  traceExpiredAt: Date,
  error: { type: String, default: null, maxlength: MAX_ERROR_LENGTH },
  createdAt: { type: Date, default: Date.now, immutable: true },
});

sessionSchema.index({ traceExpiredAt: 1, createdAt: 1 });
export const Session = mongoose.model('Session', sessionSchema);

const mismatchCase = new mongoose.Schema({
  size: Number, seed: Number, input: String, solutionOutput: String, bruteOutput: String,
}, { _id: false });

const stressSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  code: { type: String, required: true },
  brute: { type: String, required: true },
  generator: { type: String, required: true },
  size: { type: Number, required: true },
  status: { type: String, enum: STRESS_STATES, default: 'queued' },
  tested: { type: Number, default: 0 },
  original: mismatchCase,
  smallestFound: mismatchCase,
  shrinkAttempts: Number,
  shrinkErrors: Number,
  shrinkStop: String,
  seed: Number,
  input: String,
  solutionOutput: String,
  bruteOutput: String,
  program: { type: String, enum: ['solution', 'brute', 'generator'] },
  reason: String,
  message: { type: String, maxlength: MAX_ERROR_LENGTH },
  createdAt: { type: Date, default: Date.now, immutable: true },
});
export const StressTest = mongoose.model('StressTest', stressSchema);

const traceSchema = new mongoose.Schema({
  sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', required: true },
  index: { type: Number, required: true, min: 0 },
  generation: { type: Number, required: true },
  events: { type: [mongoose.Schema.Types.Mixed], required: true },
}, { versionKey: false });
traceSchema.index({ sessionId: 1, index: 1 }, { unique: true });
export const TraceChunk = mongoose.model('TraceChunk', traceSchema);

const problemSchema = new mongoose.Schema({
  site: { type: String, enum: SESSION_SITES, required: true },
  externalId: { type: String, required: true },
  title: { type: String, required: true },
  url: String,
  difficulty: Number,
  topics: [String],
});
problemSchema.index({ site: 1, externalId: 1 }, { unique: true });
export const Problem = mongoose.model('Problem', problemSchema);

const submissionSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  problemId: { type: mongoose.Schema.Types.ObjectId, ref: 'Problem', required: true },
  verdict: { type: String, required: true },
  submittedAt: { type: Date, required: true },
  source: { type: String, enum: ['cf_api', 'extension'], required: true },
  externalId: { type: String, required: true },
});
submissionSchema.index({ userId: 1, source: 1, externalId: 1 }, { unique: true });
export const Submission = mongoose.model('Submission', submissionSchema);

const importSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  handle: { type: String, required: true },
  status: { type: String, enum: ['queued', 'running', 'done', 'partial', 'failed'], default: 'queued' },
  pages: { type: Number, default: 0 },
  processed: { type: Number, default: 0 },
  inserted: { type: Number, default: 0 },
  updated: { type: Number, default: 0 },
  error: String,
  createdAt: { type: Date, default: Date.now },
});
importSchema.index({ userId: 1 }, {
  unique: true, partialFilterExpression: { status: { $in: ['queued', 'running'] } },
});
export const CodeforcesImport = mongoose.model('CodeforcesImport', importSchema);

const mistakeSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', required: true },
  problemId: String, // Sessions can carry a site-specific ID or have no problem attached.
  category: { type: String, enum: MISTAKE_CATEGORIES, required: true },
  detectedBy: { type: String, enum: ['auto', 'user'], required: true },
  createdAt: { type: Date, default: Date.now, immutable: true },
});
mistakeSchema.index({ userId: 1, sessionId: 1 }, { unique: true });
mistakeSchema.index({ userId: 1, createdAt: 1 });
export const Mistake = mongoose.model('Mistake', mistakeSchema);

const revisionSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  problemId: { type: mongoose.Schema.Types.ObjectId, ref: 'Problem', required: true },
  dueAt: { type: Date, required: true },
  stage: { type: Number, enum: [1, 2, 3], required: true },
});
revisionSchema.index({ userId: 1, problemId: 1 }, { unique: true });
revisionSchema.index({ userId: 1, dueAt: 1 });
export const Revision = mongoose.model('Revision', revisionSchema);

const userSchema = new mongoose.Schema({
  deleting: { type: Boolean, default: false },
  activeWrites: { type: Number, default: 0 },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  passwordHash: { type: String, required: true, select: false },
  name: { type: String, required: true, trim: true },
  codeforcesHandle: { type: String, trim: true },
  createdAt: { type: Date, default: Date.now, immutable: true },
});

// Newly created documents still contain the hash even with select: false.
userSchema.methods.toJSON = function () {
  const { id, email, name, codeforcesHandle, createdAt } = this;
  return { id, email, name, codeforcesHandle, createdAt };
};

export const User = mongoose.model('User', userSchema);

// The API and worker share this admission check on the same MongoDB document.
// Never hold a write claim while waiting for Codeforces or the sandbox.
export async function withAccountWrite(userId, write) {
  const claim = await User.updateOne({ _id: userId, deleting: { $ne: true } }, { $inc: { activeWrites: 1 } });
  if (!claim.matchedCount) return false;
  try {
    await write();
    return true;
  } finally {
    await User.updateOne({ _id: userId }, { $inc: { activeWrites: -1 } });
  }
}
