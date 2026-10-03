/* factory: each limiter gets its own attempt map so a burst of failed
   credential changes never locks the login page (and vice versa) */
function makeRateLimiter(maxAttempts) {
  const attempts = new Map();
  return (req, res, next) => {
    const key = req.ip || req.headers['x-forwarded-for'] || 'unknown';
    const now = Date.now();
    const windowMs = 15 * 60 * 1000; // 15 minutes

    const entry = attempts.get(key);

    if (!entry || entry.resetAt < now) {
      attempts.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }

    entry.count += 1;

    if (entry.count > maxAttempts) {
      return res
        .status(429)
        .json({ error: 'Too many attempts, please try again later' });
    }

    return next();
  };
}

const loginRateLimiter = makeRateLimiter(5);
const credChangeLimiter = makeRateLimiter(10);
const otpRequestLimiter = makeRateLimiter(3);
const otpVerifyLimiter = makeRateLimiter(8);
const otpResetLimiter = makeRateLimiter(5);

module.exports = {
  loginRateLimiter,
  credChangeLimiter,
  otpRequestLimiter,
  otpVerifyLimiter,
  otpResetLimiter,
};
