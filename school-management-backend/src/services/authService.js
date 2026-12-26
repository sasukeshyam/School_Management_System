const User = require('../models/User');
const { Student } = require('../models/Student');
const { UserRole, Role } = require('../models/Role');
const { generateAccessToken, clearPermissionCache } = require('../utils/jwt');
const { escapeRegex } = require('../utils/feeReportUtils');
const sessions = require('./sessionService');

const httpError = (msg, statusCode) => Object.assign(new Error(msg), { statusCode });

// Role slugs without populate (populate can hang on the master user's null school_id)
const rolesOf = async (userId, schoolId) => {
  const links = await UserRole.find(schoolId ? { user_id: userId, school_id: schoolId } : { user_id: userId }).lean();
  const ids = links.map((l) => l.role_id).filter(Boolean);
  if (!ids.length) return [];
  const docs = await Role.find({ _id: { $in: ids } }).lean();
  return docs.map((r) => r.slug).filter(Boolean);
};

// The token payload keeps its existing shape; sid ties it to its session
const accessTokenFor = (user, roles, sid, isMaster) => generateAccessToken(
  isMaster
    ? { userId: user._id, schoolId: null, email: user.email, sid }
    : { id: user._id, school_id: user.school_id, email: user.email, roles, sid }
);

// Sign in with an email address or, for students without an email, their admission number
const findLoginUser = async ({ identifier, school_id }) => {
  const ident = String(identifier || '').trim();
  if (!ident) return null;
  if (ident.includes('@')) {
    return User.findOne({ email: ident.toLowerCase(), school_id, is_deleted: false }).select('+password_hash');
  }
  const student = await Student.findOne({ school_id, admission_no: new RegExp(`^${escapeRegex(ident)}$`, 'i') }).select('user_id');
  if (!student) return null;
  return User.findOne({ _id: student.user_id, school_id, is_deleted: false }).select('+password_hash');
};

const login = async ({ identifier, email, password, school_id, keep_signed_in = false, req }) => {
  const user = await findLoginUser({ identifier: identifier || email, school_id });
  if (!user) throw httpError('Invalid credentials', 401);
  if (!user.is_active) throw httpError('Account is inactive', 403);
  if (!(await user.comparePassword(password))) throw httpError('Invalid credentials', 401);

  const roles = await rolesOf(user._id, school_id);
  const { session, refreshToken } = await sessions.createSession({
    userId: user._id, schoolId: user.school_id, roles, persistent: !!keep_signed_in, req,
  });
  const accessToken = accessTokenFor(user, roles, session._id, false);

  user.last_login = new Date();
  await user.save();

  return { user, accessToken, refreshToken, sessionId: session._id, roles };
};

const masterLogin = async ({ email, password, keep_signed_in = false, req }) => {
  // The same email can exist in several schools: the master account is the one that holds the master role
  const candidates = await User.find({ email: String(email || '').toLowerCase().trim(), is_active: true }).select('+password_hash');
  let user = null;
  let roles = [];
  for (const c of candidates) {
    if (!c.password_hash || !(await c.comparePassword(password))) continue;
    const r = await rolesOf(c._id, null);
    if (r.includes('master')) { user = c; roles = r; break; }
  }
  if (!user) throw httpError('Invalid credentials', 401);

  const { session, refreshToken } = await sessions.createSession({
    userId: user._id, schoolId: null, roles, persistent: !!keep_signed_in, req,
  });
  const accessToken = accessTokenFor(user, roles, session._id, true);

  return {
    user: { _id: user._id, name: user.name, email: user.email, school_id: null },
    accessToken, refreshToken, sessionId: session._id, roles,
  };
};

const refreshTokens = async (refreshToken, req) => {
  const { session, refreshToken: next } = await sessions.rotateSession(refreshToken, req);

  const user = await User.findById(session.user_id);
  if (!user || !user.is_active) {
    await sessions.revokeSession(session._id, 'user inactive');
    throw httpError('User not found', 401);
  }
  const isMaster = !session.school_id;
  const roles = await rolesOf(user._id, isMaster ? null : session.school_id);
  return { accessToken: accessTokenFor(user, roles, session._id, isMaster), refreshToken: next };
};

// Ends this device's session (or all of the user's, for an old token that has no session)
const logout = async (userId, sessionId) => {
  if (sessionId) await sessions.revokeSession(sessionId, 'signed out');
  else await sessions.revokeAllForUser(userId, 'signed out');
  await clearPermissionCache(userId.toString());
};

const logoutEverywhere = async (userId) => {
  await sessions.revokeAllForUser(userId, 'signed out everywhere');
  await clearPermissionCache(userId.toString());
};

const changePassword = async (userId, { current_password, new_password }, currentSessionId = null) => {
  const user = await User.findById(userId).select('+password_hash');
  if (!user) throw httpError('User not found', 404);

  const isMatch = await user.comparePassword(current_password);
  if (!isMatch) throw httpError('Current password is incorrect', 400);

  user.password_hash = new_password;
  await user.save();

  // a new password ends every OTHER sign-in of this account
  await sessions.revokeAllForUser(userId, 'password changed', currentSessionId);
};

module.exports = { login, masterLogin, refreshTokens, logout, logoutEverywhere, changePassword };
