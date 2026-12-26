const express = require('express');
const router  = express.Router();
const {
  login, masterLogin, refresh, logout, logoutAll, listSessions, revokeSession, changePassword, me,
} = require('../controllers/authController');
const { authenticate } = require('../middlewares/authMiddleware');

router.post('/master-login',    masterLogin);        // No school_id — master panel only
router.post('/login',           login);              // school_id + (email or admission number)
router.post('/refresh',         refresh);            // { refresh_token }
router.post('/logout',          authenticate, logout);          // this device only
router.post('/logout-all',      authenticate, logoutAll);       // every device
router.get('/sessions',         authenticate, listSessions);    // my signed-in devices
router.delete('/sessions/:id',  authenticate, revokeSession);   // sign out one of my devices
router.put('/change-password',  authenticate, changePassword);
router.get('/me',               authenticate, me);

module.exports = router;
