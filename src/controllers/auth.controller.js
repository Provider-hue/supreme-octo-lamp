const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { z } = require('zod');
const { prisma } = require('../lib/prisma');
const policy = require('../services/policy.service');

/* Admin credentials: AppSetting.adminAuth (JSON {username, hash, updatedAt})
   set via POST /api/admin/change-credentials — effective immediately at next
   login, NO redeployment. Env ADMIN_USERNAME/ADMIN_PASSWORD_HASH stays as the
   fallback until the first in-app change (fresh installs keep working). */
const CRED_KEY = 'adminAuth';

async function getEffectiveCredentials() {
  try {
    const row = await prisma.appSetting.findUnique({ where: { key: CRED_KEY } });
    if (row && row.value) {
      const parsed = JSON.parse(row.value);
      if (parsed && parsed.username && parsed.hash) {
        return { username: String(parsed.username), hash: String(parsed.hash), source: 'db' };
      }
    }
  } catch (e) {
    console.error('adminAuth lookup failed, using env credentials', e?.message || e);
  }
  return {
    username: process.env.ADMIN_USERNAME || null,
    hash: process.env.ADMIN_PASSWORD_HASH || null,
    source: 'env',
  };
}

async function login(req, res, next) {
  try {
    const { username, password } = req.body || {};

    if (!username || !password) {
      return res.status(400).json({ error: 'username and password are required' });
    }

    const creds = await getEffectiveCredentials();

    if (!creds.username || !creds.hash || !process.env.JWT_SECRET) {
      return res.status(500).json({ error: 'Admin credentials are not configured' });
    }

    const usernameOk = username === creds.username;
    const passwordOk = await bcrypt.compare(password, creds.hash);

    if (!usernameOk || !passwordOk) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    const token = jwt.sign({ username: creds.username, sub: 'admin' }, process.env.JWT_SECRET, { expiresIn: '24h' });

    return res.json({ token });
  } catch (err) {
    return next(err);
  }
}

const changeSchema = z
  .object({
    currentUsername: z.string().min(1, 'currentUsername is required'),
    currentPassword: z.string().min(1, 'currentPassword is required'),
    newUsername: z.string().min(3, 'newUsername must be at least 3 characters').max(50).optional(),
    newPassword: z.string().min(8, 'newPassword must be at least 8 characters').max(200).optional(),
  })
  .refine((d) => d.newUsername || d.newPassword, {
    message: 'Provide newUsername and/or newPassword',
    path: ['newUsername'],
  });

async function changeCredentials(req, res, next) {
  try {
    const parsed = changeSchema.parse(req.body);
    const creds = await getEffectiveCredentials();

    if (!creds.username || !creds.hash) {
      return res.status(500).json({ error: 'Admin credentials are not configured' });
    }

    // must prove knowledge of the CURRENT credentials to change them
    const userOk = parsed.currentUsername === creds.username;
    const passOk = await bcrypt.compare(parsed.currentPassword, creds.hash);
    if (!userOk || !passOk) {
      return res.status(401).json({ error: 'Current username or password is incorrect' });
    }

    const newUsername = parsed.newUsername ? parsed.newUsername.trim() : creds.username;
    const usernameChanged = newUsername !== creds.username;
    const passwordChanged = !!parsed.newPassword;
    if (!usernameChanged && !passwordChanged) {
      return res.status(400).json({ error: 'Nothing to change — provide a new username and/or password' });
    }

    const newHash = passwordChanged ? await bcrypt.hash(parsed.newPassword, 10) : creds.hash;
    const value = JSON.stringify({ username: newUsername, hash: newHash, updatedAt: new Date().toISOString() });

    await prisma.appSetting.upsert({
      where: { key: CRED_KEY },
      create: { key: CRED_KEY, value },
      update: { value },
    });

    policy.audit('ADMIN_CREDENTIALS_CHANGED', {
      actor: (req.admin && req.admin.username) || 'unknown',
      usernameChanged,
      passwordChanged,
    });

    return res.json({
      ok: true,
      username: newUsername,
      note: 'New credentials take effect at the next login. Sessions already logged in stay valid until they expire or log out.',
    });
  } catch (err) {
    return next(err);
  }
}

async function getMe(req, res, next) {
  try {
    const creds = await getEffectiveCredentials();
    return res.json({ username: creds.username, source: creds.source });
  } catch (err) {
    return next(err);
  }
}

module.exports = { login, changeCredentials, getMe };
