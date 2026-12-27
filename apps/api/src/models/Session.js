import mongoose from 'mongoose';
import { SESSION_SITES, SESSION_STATES } from '@bugnary/shared';

const sessionSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, immutable: true },
  site: { type: String, enum: SESSION_SITES, required: true },
  problemId: String,
  language: { type: String, enum: ['C++17'], required: true },
  code: { type: String, required: true },
  input: { type: String, default: '' },
  expected: String,
  status: { type: String, enum: SESSION_STATES, default: 'queued', required: true },
  error: { type: String, default: null },
  createdAt: { type: Date, default: Date.now, immutable: true },
});

export const Session = mongoose.model('Session', sessionSchema);
