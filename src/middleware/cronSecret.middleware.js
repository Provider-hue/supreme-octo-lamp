function cronSecretMiddleware(req, res, next) {
  const provided = req.headers['x-cron-secret'];

  if (!provided || provided !== process.env.CRON_SECRET) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  return next();
}

module.exports = cronSecretMiddleware;
