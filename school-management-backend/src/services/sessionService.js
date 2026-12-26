const mongoose = require('mongoose');
const Session  = require('../models/AuthSession');
const { hashToken, newRefreshToken, sessionLifetimeMs, decideRefresh, deviceLabel } = require('../utils/sessionRules');

const httpError = (msg, statusCode = 400) => Object.assign(new Error(msg), { statusCode });
const cleanIp   = (ip) => String(ip || '').replace(/^::ffff:/, '').slice(0, 64);

// "Is this session still alive?" is asked on every request, so the answer is remembered for a few
// seconds. A revoked session therefore stops working within ~15 s even across several servers.
const CACHE_MS = 15 * 1000;
const cache = new Map(); // sessionId -> { ok, at }
const forget = (id) => cache.delete(String(id));

const createSession = async ({ userId, schoolId = null, roles = [], persistent = false, req }) => {
  const refreshToken = newRefreshToken();
  const ua = String(req?.headers?.['user-agent'] || '');
  const session = await Session.create({
    user_id:      userId,
    school_id:    schoolId || null,
    token_hash:   hashToken(refreshToken),
    persistent:   !!persistent,
    user_agent:   ua.slice(0, 300),
    device:       deviceLabel(ua),
    ip:           cleanIp(req?.ip),
    last_used_at: new Date(),
    expires_at:   new Date(Date.now() + sessionLifetimeMs({ roles, persistent })),
  });
  return { session, refreshToken };
};

// Exchanges a refresh token for a new one (rotation). Returns { session, refreshToken }.
// refreshToken is null when two requests raced and the other one already rotated it;
// the client keeps the token it got from the winner.
const rotateSession = async (refreshToken, req) => {
  const presented = hashToken(refreshToken);
  const session = await Session.findOne({ $or: [{ token_hash: presented }, { prev_token_hash: presented }] });
  const decision = decideRefresh({ session, presentedHash: presented });

  if (decision.action === 'reuse') await revokeSession(session._id, 'refresh token reused');
  if (decision.action === 'reject' || decision.action === 'reuse') {
    throw httpError('Session expired, please sign in again', 401);
  }
  if (decision.action === 'grace') return { session, refreshToken: null };

  const next = newRefreshToken();
  const updated = await Session.findOneAndUpdate(
    { _id: session._id, token_hash: presented, revoked_at: null }, // only one concurrent request can win
    { $set: { prev_token_hash: presented, token_hash: hashToken(next), rotated_at: new Date(), last_used_at: new Date(), ip: cleanIp(req?.ip) } },
    { new: true }
  );
  if (!updated) return { session, refreshToken: null };
  return { session: updated, refreshToken: next };
};

const isSessionActive = async (sessionId) => {
  const key = String(sessionId);
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.ok;

  let ok = false;
  if (mongoose.isValidObjectId(key)) {
    const s = await Session.findById(key).select('revoked_at expires_at').lean();
    ok = !!s && !s.revoked_at && new Date(s.expires_at).getTime() > Date.now();
  }
  if (cache.size > 5000) cache.clear();
  cache.set(key, { ok, at: Date.now() });
  return ok;
};

const revokeSession = async (sessionId, reason = 'signed out') => {
  await Session.updateOne({ _id: sessionId, revoked_at: null }, { $set: { revoked_at: new Date(), revoked_reason: reason } });
  forget(sessionId);
};

// Ends every live session of a user (optionally keeping one). Returns how many were ended.
const revokeAllForUser = async (userId, reason = 'signed out', exceptSessionId = null) => {
  const filter = { user_id: userId, revoked_at: null, expires_at: { $gt: new Date() } };
  if (exceptSessionId) filter._id = { $ne: exceptSessionId };
  const rows = await Session.find(filter).select('_id').lean();
  if (!rows.length) return 0;
  await Session.updateMany({ _id: { $in: rows.map((r) => r._id) }, revoked_at: null }, { $set: { revoked_at: new Date(), revoked_reason: reason } });
  rows.forEach((r) => forget(r._id));
  return rows.length;
};

// A user ends one of THEIR OWN sessions (another device)
const revokeOwnSession = async (userId, sessionId) => {
  if (!mongoose.isValidObjectId(sessionId)) throw httpError('Session not found', 404);
  const res = await Session.updateOne({ _id: sessionId, user_id: userId, revoked_at: null }, { $set: { revoked_at: new Date(), revoked_reason: 'signed out from another device' } });
  if (!res.matchedCount) throw httpError('Session not found', 404);
  forget(sessionId);
};

const listSessions = async (userId, currentSessionId) => {
  const rows = await Session.find({ user_id: userId, revoked_at: null, expires_at: { $gt: new Date() } })
    .sort({ last_used_at: -1 }).lean();
  return rows.map((s) => ({
    _id: s._id, device: s.device || 'Unknown device', ip: s.ip || '', persistent: !!s.persistent,
    created_at: s.created_at, last_used_at: s.last_used_at, expires_at: s.expires_at,
    current: String(s._id) === String(currentSessionId),
  }));
};

module.exports = { createSession, rotateSession, isSessionActive, revokeSession, revokeAllForUser, revokeOwnSession, listSessions };
