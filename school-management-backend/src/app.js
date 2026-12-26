const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const mongoSanitize = require('express-mongo-sanitize');
const xssClean = require('xss-clean');
const hpp = require('hpp');
const compression = require('compression');
const cookieParser = require('cookie-parser');
const rateLimit = require('express-rate-limit');
const { verifyAccessToken } = require('./utils/jwt');
const { makeClientKey } = require('./utils/rateLimitKey');

const { errorHandler, notFound } = require('./middlewares/errorMiddleware');
const logger = require('./config/logger');

// Route imports
const authRoutes          = require('./routes/authRoutes');
const schoolRoutes        = require('./routes/schoolRoutes');
const sessionRoutes       = require('./routes/sessionRoutes');
const roleRoutes          = require('./routes/roleRoutes');
const permissionRoutes    = require('./routes/permissionRoutes');
const userRoutes          = require('./routes/userRoutes');
const studentRoutes       = require('./routes/studentRoutes');
const parentRoutes        = require('./routes/parentRoutes');
const teacherRoutes       = require('./routes/teacherRoutes');
const staffRoutes         = require('./routes/staffRoutes');
const admissionRoutes     = require('./routes/admissionRoutes');
const leaveRoutes         = require('./routes/leaveRoutes');
const classRoutes         = require('./routes/classRoutes');
const sectionRoutes       = require('./routes/sectionRoutes');
const shiftRoutes         = require('./routes/shiftRoutes');
const classSetupRoutes    = require('./routes/classSetupRoutes');
const subjectRoutes       = require('./routes/subjectRoutes');
const subjectAssignRoutes = require('./routes/subjectAssignRoutes');
const classRoutineRoutes  = require('./routes/classRoutineRoutes');
const lessonPlanRoutes    = require('./routes/lessonPlanRoutes');
const studyMaterialRoutes = require('./routes/studyMaterialRoutes');
const attendanceRoutes    = require('./routes/attendanceRoutes');
const examTypeRoutes      = require('./routes/examTypeRoutes');
const markGradeRoutes     = require('./routes/markGradeRoutes');
const examRoutes          = require('./routes/examRoutes');
const examAssignRoutes    = require('./routes/examAssignRoutes');
const examRoutineRoutes   = require('./routes/examRoutineRoutes');
const markRegisterRoutes  = require('./routes/markRegisterRoutes');
const admitCardRoutes     = require('./routes/admitCardRoutes');
const marksheetRoutes     = require('./routes/marksheetRoutes');
const feeRoutes           = require('./routes/feeRoutes');
const transactionRoutes   = require('./routes/transactionRoutes');
const assignmentRoutes    = require('./routes/assignmentRoutes');
const submissionRoutes    = require('./routes/submissionRoutes');
const bookCategoryRoutes  = require('./routes/bookCategoryRoutes');
const bookRoutes          = require('./routes/bookRoutes');
const libraryMemberRoutes = require('./routes/libraryMemberRoutes');
const bookIssueRoutes     = require('./routes/bookIssueRoutes');
const eventRoutes         = require('./routes/eventRoutes');
const notificationRoutes  = require('./routes/notificationRoutes');
const dashboardRoutes     = require('./routes/dashboardRoutes');
const quizRoutes          = require('./routes/quizRoutes');

const app = express();

// ─── Security Middleware ───────────────────────────────────────────────────────
app.use(helmet());
app.use(cors({
  origin: process.env.CLIENT_URL,
  credentials: true,
}));
app.use(mongoSanitize());
app.use(xssClean());
app.use(hpp());

// ─── Rate limiting ────────────────────────────────────────────────────────────
// Behind a proxy (Render, a Kubernetes ingress) set TRUST_PROXY=1 so req.ip is the real client.
app.set('trust proxy', Number(process.env.TRUST_PROXY) || false);

// One bucket per LOGGED-IN USER (a school office shares one IP, so per-IP limits lock everyone
// out together). Per minute, so a burst of page loads can never lock anyone out for 15 minutes.
const clientKey = makeClientKey(verifyAccessToken);
const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: parseInt(process.env.API_RATE_LIMIT_PER_MIN) || 300,
  keyGenerator: clientKey,
  standardHeaders: true,   // RateLimit-Limit / RateLimit-Remaining / RateLimit-Reset on every response
  legacyHeaders: false,
  message: { success: false, message: 'Too many requests, please slow down and try again in a minute.' },
});
app.use('/api', limiter);

// The public admission form has no login, so it keeps its own per-address cap against spam.
app.use('/api/v1/admissions/apply', rateLimit({
  windowMs: 60 * 60 * 1000,
  max: parseInt(process.env.APPLY_RATE_LIMIT_PER_HOUR) || 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many applications from this network, please try again later.' },
}));

// ─── General Middleware ────────────────────────────────────────────────────────
app.use(compression());
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// (placed after the body is parsed, so the account email is available to the key)
// Sign-in: strict per account and address (stops password guessing) plus a wider cap per address.
// Only the credential endpoints are limited this hard; token refresh and the rest are not.
const loginPaths = ['/api/v1/auth/login', '/api/v1/auth/master-login'];
app.use(loginPaths, rateLimit({
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.AUTH_RATE_LIMIT_MAX) || 20,
  keyGenerator: (req) => `${req.ip}|${String(req.body?.identifier || req.body?.email || '').toLowerCase()}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many login attempts for this account, please try again in a few minutes.' },
}));
app.use(loginPaths, rateLimit({
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.AUTH_IP_RATE_LIMIT_MAX) || 300,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, message: 'Too many login attempts from this network, please try again later.' },
}));

app.use(cookieParser());

if (process.env.NODE_ENV === 'development') {
  app.use(morgan('dev'));
}

// ─── Health Check ─────────────────────────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString(), env: process.env.NODE_ENV });
});

// ─── API Routes ───────────────────────────────────────────────────────────────
const BASE = '/api/v1';

app.use(`${BASE}/auth`,            authRoutes);
app.use(`${BASE}/schools`,         schoolRoutes);
app.use(`${BASE}/sessions`,        sessionRoutes);
app.use(`${BASE}/roles`,           roleRoutes);
app.use(`${BASE}/permissions`,     permissionRoutes);
app.use(`${BASE}/users`,           userRoutes);
app.use(`${BASE}/students`,        studentRoutes);
app.use(`${BASE}/parents`,         parentRoutes);
app.use(`${BASE}/teachers`,        teacherRoutes);
app.use(`${BASE}/staff`,           staffRoutes);
app.use(`${BASE}/admissions`,      admissionRoutes);
app.use(`${BASE}/leaves`,          leaveRoutes);
app.use(`${BASE}/classes`,         classRoutes);
app.use(`${BASE}/sections`,        sectionRoutes);
app.use(`${BASE}/shifts`,          shiftRoutes);
app.use(`${BASE}/class-setups`,    classSetupRoutes);
app.use(`${BASE}/subjects`,        subjectRoutes);
app.use(`${BASE}/subject-assigns`, subjectAssignRoutes);
app.use(`${BASE}/class-routines`,  classRoutineRoutes);
app.use(`${BASE}/lesson-plans`,    lessonPlanRoutes);
app.use(`${BASE}/study-materials`, studyMaterialRoutes);
app.use(`${BASE}/attendance`,      attendanceRoutes);
app.use(`${BASE}/exam-types`,      examTypeRoutes);
app.use(`${BASE}/mark-grades`,     markGradeRoutes);
app.use(`${BASE}/exams`,           examRoutes);
app.use(`${BASE}/exam-assigns`,    examAssignRoutes);
app.use(`${BASE}/exam-routines`,   examRoutineRoutes);
app.use(`${BASE}/mark-registers`,  markRegisterRoutes);
app.use(`${BASE}/admit-cards`,     admitCardRoutes);
app.use(`${BASE}/marksheets`,      marksheetRoutes);
app.use(`${BASE}/fees`,            feeRoutes);
app.use(`${BASE}/transactions`,    transactionRoutes);
app.use(`${BASE}/assignments`,     assignmentRoutes);
app.use(`${BASE}/submissions`,     submissionRoutes);
app.use(`${BASE}/book-categories`, bookCategoryRoutes);
app.use(`${BASE}/books`,           bookRoutes);
app.use(`${BASE}/library-members`, libraryMemberRoutes);
app.use(`${BASE}/book-issues`,     bookIssueRoutes);
app.use(`${BASE}/events`,          eventRoutes);
app.use(`${BASE}/notifications`,   notificationRoutes);
app.use(`${BASE}/dashboard`,       dashboardRoutes);
app.use(`${BASE}/quizzes`,         quizRoutes);

// ─── Error Handling ───────────────────────────────────────────────────────────
app.use(notFound);
app.use(errorHandler);

module.exports = app;
