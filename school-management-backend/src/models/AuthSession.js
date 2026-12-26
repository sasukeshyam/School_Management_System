const mongoose = require('mongoose');
const S = mongoose.Schema.Types.ObjectId;

// One row per sign-in (NOT the academic year: that is models/Session.js) (per browser tab / device). The refresh token itself is never stored,
// only its SHA-256 hash, so a leaked database can't be used to sign in.
const sessionSchema = new mongoose.Schema({
  user_id:   { type: S, ref: 'User', required: true, index: true },
  school_id: { type: S, ref: 'School', default: null },

  token_hash:      { type: String, required: true, unique: true }, // hash of the CURRENT refresh token
  prev_token_hash: { type: String, index: true },                  // the token it replaced (kept to spot reuse)
  rotated_at:      { type: Date },

  persistent:   { type: Boolean, default: false },                 // "keep me signed in"
  user_agent:   { type: String },
  device:       { type: String },
  ip:           { type: String },
  last_used_at: { type: Date, default: Date.now },
  expires_at:   { type: Date, required: true },

  revoked_at:     { type: Date },
  revoked_reason: { type: String },
}, { timestamps: { createdAt: 'created_at', updatedAt: 'updated_at' } });

sessionSchema.index({ expires_at: 1 }, { expireAfterSeconds: 0 });          // MongoDB deletes expired sessions
sessionSchema.index({ user_id: 1, revoked_at: 1, expires_at: -1 });

module.exports = mongoose.model('AuthSession', sessionSchema);
