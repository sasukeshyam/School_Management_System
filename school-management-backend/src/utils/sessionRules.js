const crypto = require('crypto');

const HOUR = 3600 * 1000;
const DAY  = 24 * HOUR;
const REFRESH_GRACE_MS = 60 * 1000; // a just-replaced refresh token is still honoured for this long

const hashToken       = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');
const newRefreshToken = () => crypto.randomBytes(32).toString('hex');

// Students and parents use the portal; everyone else (admins, teachers, accountants, master) is staff
const isPortalUser = (roles = []) => roles.length > 0 && roles.every((r) => r === 'student' || r === 'parent');

// How long a sign-in lasts. Staff sessions are shorter than student/parent sessions.
// "Keep me signed in" lasts days; a normal (per-tab) sign-in lasts hours.
const sessionLifetimeMs = ({ roles, persistent }, env = process.env) => {
  const num = (v, d) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : d; };
  if (isPortalUser(roles)) {
    return persistent ? num(env.SESSION_PORTAL_KEEP_DAYS, 30) * DAY : num(env.SESSION_PORTAL_HOURS, 24) * HOUR;
  }
  return persistent ? num(env.SESSION_STAFF_KEEP_DAYS, 7) * DAY : num(env.SESSION_STAFF_HOURS, 12) * HOUR;
};

// What a refresh request should do, given the session found for the presented token's hash.
//   rotate : the current token, issue a new one
//   grace  : the token that was replaced a moment ago (two requests raced): new access token only
//   reuse  : an old token used after the grace period, so it may have been copied: end the session
//   reject : unknown, revoked or expired
const decideRefresh = ({ session, presentedHash, now = Date.now(), graceMs = REFRESH_GRACE_MS }) => {
  if (!session) return { action: 'reject', reason: 'invalid' };
  if (session.revoked_at) return { action: 'reject', reason: 'revoked' };
  if (new Date(session.expires_at).getTime() <= now) return { action: 'reject', reason: 'expired' };
  if (presentedHash === session.token_hash) return { action: 'rotate' };
  if (session.prev_token_hash && presentedHash === session.prev_token_hash) {
    const rotated = session.rotated_at ? new Date(session.rotated_at).getTime() : 0;
    return now - rotated <= graceMs ? { action: 'grace' } : { action: 'reuse' };
  }
  return { action: 'reject', reason: 'invalid' };
};

// "Chrome on macOS" from a User-Agent string
const deviceLabel = (ua = '') => {
  const s = String(ua);
  if (!s) return 'Unknown device';
  const browser = /Edg(e|A|iOS)?\//.test(s) ? 'Edge'
    : /OPR\/|Opera/.test(s) ? 'Opera'
    : /Firefox\/|FxiOS\//.test(s) ? 'Firefox'
    : /Chrome\/|CriOS\//.test(s) ? 'Chrome'
    : /Safari\//.test(s) ? 'Safari' : null;
  const os = /iPhone|iPad|iPod/.test(s) ? 'iOS'
    : /Android/.test(s) ? 'Android'
    : /Windows/.test(s) ? 'Windows'
    : /Mac OS X|Macintosh/.test(s) ? 'macOS'
    : /CrOS/.test(s) ? 'ChromeOS'
    : /Linux/.test(s) ? 'Linux' : null;
  if (browser && os) return `${browser} on ${os}`;
  return browser || os || 'Unknown device';
};

module.exports = { hashToken, newRefreshToken, isPortalUser, sessionLifetimeMs, decideRefresh, deviceLabel, REFRESH_GRACE_MS };
