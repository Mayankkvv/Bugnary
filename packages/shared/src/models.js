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
  error: { type: String, default: null, maxlength: MAX_ERROR_LENGTH },
  createdAt: { type: Date, default: Date.now, immutable: true },
});

export const Session = mongoose.model('Session', sessionSchema);

const traceSchema = new mongoose.Schema({
  sessionId: { type: mongoose.Schema.Types.ObjectId, ref: 'Session', required: true },
  index: { type: Number, required: true, min: 0 },
  generation: { type: Number, required: true },
  events: { type: [mongoose.Schema.Types.Mixed], required: true },
}, { versionKey: false });
traceSchema.index({ sessionId: 1, index: 1 }, { unique: true });
export const TraceChunk = mongoose.model('TraceChunk', traceSchema);
