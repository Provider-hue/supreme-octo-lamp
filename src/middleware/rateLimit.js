const attempts = new Map();

function loginRateLimiter(req, res, next) {
  const key = req.ip || req.headers['x-forwarded-for'] || 'unknown';
  const now = Date.now();
  const windowMs = 15 * 60 * 1000; // 15 minutes
  const maxAttempts = 5;

  const entry = attempts.get(key);

  if (!entry || entry.resetAt < now) {
    attempts.set(key, { count: 1, resetAt: now + windowMs });
    return next();
  }

  entry.count += 1;

  if (entry.count > maxAttempts) {
    return res
      .status(429)
      .json({ error: 'Too many login attempts, please try again later' });
  }

  return next();
}

module.exports = { loginRateLimiter };
