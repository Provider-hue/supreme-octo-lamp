const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const { z } = require('zod');
const { prisma } = require('../lib/prisma');
const policy = require('../services/policy.service');
const emailService = require('../services/email.service');

/* Admin credentials: AppSetting.adminAuth (JSON {username, hash, updatedAt})
   set via POST /api/admin/change-credentials — effective immediately at next
   login, NO redeployment. Supabase is the source of truth; env
   ADMIN_USERNAME/ADMIN_PASSWORD_HASH exists only to bootstrap a fresh install
   (and to recover if the AppSetting row is ever lost again). */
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

/* Bootstrap: while env still carries ADMIN_PASSWORD_HASH, the first successful
   env login copies those credentials into AppSetting.adminAuth. From then on
   Supabase holds the password — dashboard changes survive every redeploy and
   ADMIN_PASSWORD_HASH can be deleted from env. Never runs when a DB row
   already exists, so it can't clobber a password changed from the dashboard. */
async function bootstrapFromEnv(creds) {
  if (creds.source !== 'env' || !creds.username || !creds.hash) return false;
  try {
    const value = JSON.stringify({
      username: creds.username,
      hash: creds.hash,
      updatedAt: new Date().toISOString(),
    });
    await prisma.appSetting.upsert({
      where: { key: CRED_KEY },
      create: { key: CRED_KEY, value },
      update: { value },
    });
    console.log('[adminAuth] bootstrapped AppSetting.adminAuth from env — password now lives in Supabase');
    return true;
  } catch (e) {
    console.error('[adminAuth] bootstrap upsert failed (will retry on next login)', e?.message || e);
    return false;
  }
}

async function login(req, res, next) {
  try {
    const { username, password } = req.body || {};

    if (!username || !password) {
      return res.status(400).json({ error: 'username and password are required' });
    }

    const creds = await getEffectiveCredentials();

    if (!creds.username || !creds.hash || !process.env.JWT_SECRET) {
      if (!creds.hash) {
        console.error('[adminAuth] no AppSetting.adminAuth row and no ADMIN_PASSWORD_HASH env — log in impossible; use the forgot-password reset to create one');
      }
      return res.status(500).json({ error: 'Admin credentials are not configured' });
    }

    const usernameOk = username === creds.username;
    const passwordOk = await bcrypt.compare(password, creds.hash);

    if (!usernameOk || !passwordOk) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    if (creds.source === 'env') {
      await bootstrapFromEnv(creds);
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

/* ---------------- forgot password (Brevo OTP) ----------------
   OTP lives in AppSetting.passwordResetOtp as JSON
   { codeHash, expiresAt, attempts, verified } — only the HMAC of the
   code is stored, never the code itself. One pending reset at a time. */
const OTP_KEY = 'passwordResetOtp';
const OTP_MAX_ATTEMPTS = 5;

function hashOtp(code) {
  const secret = process.env.JWT_SECRET || '';
  return crypto.createHmac('sha256', secret).update(String(code)).digest('hex');
}

function otpMatches(storedHash, code) {
  const a = Buffer.from(String(storedHash || ''), 'utf8');
  const b = Buffer.from(hashOtp(code), 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function generateOtp() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

async function readOtpRecord() {
  try {
    const row = await prisma.appSetting.findUnique({ where: { key: OTP_KEY } });
    if (!row || !row.value) return null;
    const parsed = JSON.parse(row.value);
    return parsed && parsed.codeHash ? parsed : null;
  } catch {
    return null;
  }
}

async function writeOtpRecord(record) {
  const value = JSON.stringify(record);
  await prisma.appSetting.upsert({
    where: { key: OTP_KEY },
    create: { key: OTP_KEY, value },
    update: { value },
  });
}

async function clearOtpRecord() {
  await prisma.appSetting.deleteMany({ where: { key: OTP_KEY } });
}

function isExpired(record) {
  return !record.expiresAt || Date.parse(record.expiresAt) <= Date.now();
}

async function requestOtp(req, res, next) {
  try {
    if (!process.env.JWT_SECRET) {
      return res.status(500).json({ error: 'Server is not configured' });
    }
    if (!emailService.isConfigured()) {
      return res.status(500).json({ error: 'Password recovery email is not configured on the server' });
    }

    const to = process.env.BREVO_ADMIN_EMAIL;
    if (!to) {
      return res.status(500).json({ error: 'BREVO_ADMIN_EMAIL is not set' });
    }

    const creds = await getEffectiveCredentials();
    const firstName = (creds.username || 'Admin').split(/[._\- ]/)[0] || 'Admin';

    const code = generateOtp();
    const record = {
      codeHash: hashOtp(code),
      expiresAt: new Date(Date.now() + emailService.OTP_TTL_MINUTES * 60 * 1000).toISOString(),
      attempts: 0,
      verified: false,
      sentAt: new Date().toISOString(),
    };

    await writeOtpRecord(record);
    try {
      await emailService.sendOtpEmail(to, code, firstName);
    } catch (sendErr) {
      await clearOtpRecord();
      throw sendErr;
    }

    policy.audit('PASSWORD_RESET_OTP_SENT', { to });

    return res.json({
      ok: true,
      expiresInMinutes: emailService.OTP_TTL_MINUTES,
      message: `A 6-digit code has been sent to ${to}`,
    });
  } catch (err) {
    console.error('OTP send failed', err?.message || err);
    policy.audit('PASSWORD_RESET_OTP_FAILED', { reason: String(err?.message || err).slice(0, 200) });
    return res.status(502).json({ error: 'Could not send the OTP email. Please try again later.' });
  }
}

const verifySchema = z.object({ code: z.string().regex(/^\d{6}$/, 'Code must be 6 digits') });

async function verifyOtp(req, res, next) {
  try {
    if (!process.env.JWT_SECRET) {
      return res.status(500).json({ error: 'Server is not configured' });
    }

    const { code } = verifySchema.parse(req.body);
    const record = await readOtpRecord();

    if (!record || isExpired(record)) {
      await clearOtpRecord();
      return res.status(400).json({ error: 'Code expired or invalid. Request a new one.' });
    }

    if ((record.attempts || 0) >= OTP_MAX_ATTEMPTS) {
      await clearOtpRecord();
      return res.status(429).json({ error: 'Too many wrong attempts. Request a new code.' });
    }

    if (!otpMatches(record.codeHash, code)) {
      record.attempts = (record.attempts || 0) + 1;
      await writeOtpRecord(record);
      const left = OTP_MAX_ATTEMPTS - record.attempts;
      if (left <= 0) {
        await clearOtpRecord();
        return res.status(429).json({ error: 'Too many wrong attempts. Request a new code.' });
      }
      return res.status(400).json({ error: `Incorrect code. ${left} attempt${left === 1 ? '' : 's'} left.` });
    }

    record.verified = true;
    record.verifiedAt = new Date().toISOString();
    await writeOtpRecord(record);

    policy.audit('PASSWORD_RESET_OTP_VERIFIED', {});

    return res.json({ ok: true, message: 'Code verified. Choose a new password.' });
  } catch (err) {
    return next(err);
  }
}

const resetSchema = z.object({
  newPassword: z.string().min(8, 'New password must be at least 8 characters').max(200),
});

async function resetPassword(req, res, next) {
  try {
    if (!process.env.JWT_SECRET) {
      return res.status(500).json({ error: 'Server is not configured' });
    }

    const { newPassword } = resetSchema.parse(req.body);

    const record = await readOtpRecord();
    if (!record || isExpired(record)) {
      await clearOtpRecord();
      return res.status(400).json({ error: 'Session expired. Start the password reset again.' });
    }
    if (!record.verified) {
      return res.status(400).json({ error: 'Verify the OTP code first.' });
    }

    const creds = await getEffectiveCredentials();
    if (!creds.username) {
      return res.status(500).json({ error: 'Admin credentials are not configured' });
    }

    const newHash = await bcrypt.hash(newPassword, 10);
    const value = JSON.stringify({
      username: creds.username,
      hash: newHash,
      updatedAt: new Date().toISOString(),
    });

    await prisma.appSetting.upsert({
      where: { key: CRED_KEY },
      create: { key: CRED_KEY, value },
      update: { value },
    });

    await clearOtpRecord();

    policy.audit('PASSWORD_RESET_COMPLETED', { actor: creds.username });

    return res.json({
      ok: true,
      message: 'Password updated. Sign in with your new password.',
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = { login, changeCredentials, getMe, requestOtp, verifyOtp, resetPassword };
