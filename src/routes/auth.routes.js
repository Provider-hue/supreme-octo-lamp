const express = require('express');
const router = express.Router();
const { login, changeCredentials, getMe, requestOtp, verifyOtp, resetPassword } = require('../controllers/auth.controller');
const {
  loginRateLimiter,
  credChangeLimiter,
  otpRequestLimiter,
  otpVerifyLimiter,
  otpResetLimiter,
} = require('../middleware/rateLimit');
const auth = require('../middleware/auth.middleware');

router.post('/login', loginRateLimiter, login);

/* forgot password — email OTP via Brevo, three steps */
router.post('/forgot-password/request', otpRequestLimiter, requestOtp);
router.post('/forgot-password/verify', otpVerifyLimiter, verifyOtp);
router.post('/forgot-password/reset', otpResetLimiter, resetPassword);

/* in-app credential management — DB-backed, no redeploy needed */
router.get('/me', auth, getMe);
router.post('/change-credentials', auth, credChangeLimiter, changeCredentials);

module.exports = router;
