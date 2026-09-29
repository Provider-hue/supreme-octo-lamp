const express = require('express');
const router = express.Router();
const { login, changeCredentials, getMe } = require('../controllers/auth.controller');
const { loginRateLimiter, credChangeLimiter } = require('../middleware/rateLimit');
const auth = require('../middleware/auth.middleware');

router.post('/login', loginRateLimiter, login);

/* in-app credential management — DB-backed, no redeploy needed */
router.get('/me', auth, getMe);
router.post('/change-credentials', auth, credChangeLimiter, changeCredentials);

module.exports = router;
