import mongoose from 'mongoose';

const userSchema = new mongoose.Schema({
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
