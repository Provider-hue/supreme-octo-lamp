const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

async function login(req, res, next) {
  try {
    const { username, password } = req.body || {};

    if (!username || !password) {
      return res.status(400).json({ error: 'username and password are required' });
    }

    const expectedUsername = process.env.ADMIN_USERNAME;
    const expectedHash = process.env.ADMIN_PASSWORD_HASH;

    if (!expectedUsername || !expectedHash || !process.env.JWT_SECRET) {
      return res.status(500).json({ error: 'Admin credentials are not configured' });
    }

    const usernameOk = username === expectedUsername;
    const passwordOk = await bcrypt.compare(password, expectedHash);

    if (!usernameOk || !passwordOk) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = jwt.sign({ username, sub: 'admin' }, process.env.JWT_SECRET, { expiresIn: '24h' });

    return res.json({ token });
  } catch (err) {
    return next(err);
  }
}

module.exports = { login };
