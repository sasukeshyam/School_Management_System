const authService = require('../services/authService');
const sessions    = require('../services/sessionService');
const { sendSuccess, sendError } = require('../utils/response');

// Sign-in no longer uses a cookie: the browser keeps the refresh token for its own tab/session
const tokenBody = (r) => ({ access_token: r.accessToken, refresh_token: r.refreshToken, session_id: r.sessionId });

// ─── Master login — no school_id required ─────────────────────────────────────
const masterLogin = async (req, res, next) => {
  try {
    const { email, password, keep_signed_in } = req.body || {};
    if (!email || !password) return sendError(res, 'Email and password are required', 400);
    const r = await authService.masterLogin({ email, password, keep_signed_in: !!keep_signed_in, req });
    res.clearCookie('refreshToken'); // remove the old cookie-based sign-in
    sendSuccess(res, { user: r.user, roles: r.roles, ...tokenBody(r) }, 'Master login successful');
  } catch (err) { next(err); }
};

const login = async (req, res, next) => {
  try {
    const { identifier, email, password, school_id, keep_signed_in } = req.body || {};
    if (!(identifier || email) || !password || !school_id) {
      return sendError(res, 'Email or admission number, password and school_id are required', 400);
    }
    const r = await authService.login({ identifier, email, password, school_id, keep_signed_in: !!keep_signed_in, req });
    res.clearCookie('refreshToken');
    sendSuccess(res, { user: r.user, roles: r.roles, ...tokenBody(r) }, 'Login successful');
  } catch (err) { next(err); }
};

const refresh = async (req, res, next) => {
  try {
    const token = req.body?.refresh_token;
    if (!token) return sendError(res, 'Refresh token required', 401);
    const r = await authService.refreshTokens(token, req);
    // refresh_token is null when a parallel request already rotated it; the client keeps its newer one
    sendSuccess(res, { access_token: r.accessToken, refresh_token: r.refreshToken }, 'Token refreshed');
  } catch (err) { next(err); }
};

const logout = async (req, res, next) => {
  try {
    await authService.logout(req.user._id, req.sessionId);
    res.clearCookie('refreshToken');
    sendSuccess(res, {}, 'Logged out successfully');
  } catch (err) { next(err); }
};

const logoutAll = async (req, res, next) => {
  try {
    await authService.logoutEverywhere(req.user._id);
    res.clearCookie('refreshToken');
    sendSuccess(res, {}, 'Signed out on all devices');
  } catch (err) { next(err); }
};

const listSessions = async (req, res, next) => {
  try { sendSuccess(res, await sessions.listSessions(req.user._id, req.sessionId)); } catch (err) { next(err); }
};

const revokeSession = async (req, res, next) => {
  try {
    await sessions.revokeOwnSession(req.user._id, req.params.id);
    sendSuccess(res, {}, 'Device signed out');
  } catch (err) { next(err); }
};

const changePassword = async (req, res, next) => {
  try {
    await authService.changePassword(req.user._id, req.body, req.sessionId);
    sendSuccess(res, {}, 'Password changed successfully');
  } catch (err) { next(err); }
};

const me = async (req, res, next) => {
  try {
    sendSuccess(res, { user: req.user }, 'Profile fetched');
  } catch (err) { next(err); }
};

module.exports = { login, masterLogin, refresh, logout, logoutAll, listSessions, revokeSession, changePassword, me };
