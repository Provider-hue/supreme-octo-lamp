const { z } = require('zod');
const { prisma } = require('../lib/prisma');
const policy = require('../services/policy.service');

const dateSchema = z.string().refine((v) => !isNaN(Date.parse(v)), 'must be a valid ISO date');

const CONSENT_SOURCES = ['WEBSITE', 'SALON_DESK', 'QR_CODE', 'ADMIN', 'IMPORT', 'WHATSAPP', 'OTHER'];

const createUserSchema = z.object({
  name: z.string().min(1, 'name is required').max(200),
  wpNo: z.string().regex(/^\+?[1-9]\d{6,14}$/, 'Invalid phone number (E.164)'),
  dob: dateSchema.optional(),
  gender: z.string().max(20).optional(),
  // required: the front-desk form must record an explicit opt-in / opt-out choice
  marketingOptIn: z.boolean({
    required_error: 'marketingOptIn is required (true = agreed to offers, false = declined)',
    invalid_type_error: 'marketingOptIn must be boolean',
  }),
});

const updateUserSchema = z
  .object({
    name: z.string().min(1).max(200).optional(),
    wpNo: z.string().regex(/^\+?[1-9]\d{6,14}$/).optional(),
    dob: dateSchema.optional(),
    gender: z.string().max(20).nullable().optional(),
    lastVisitAt: dateSchema.optional(),
    reengagementSent: z.boolean().optional(),
  })
  .refine((d) => Object.keys(d).length > 0, 'No fields to update');

function matchesInactive(users, inactiveDays) {
  const n = parseInt(inactiveDays, 10);
  if (Number.isNaN(n)) return users;
  const cutoff = new Date(Date.now() - n * 24 * 60 * 60 * 1000);
  return users.filter((u) => !u.lastVisitAt || new Date(u.lastVisitAt) <= cutoff);
}

function getUtcMonth(dob) {
  return new Date(dob).getUTCMonth() + 1;
}

function getUtcDay(dob) {
  return new Date(dob).getUTCDate();
}

async function listUsers(req, res, next) {
  try {
    const { search, dobMonth, dobDay, inactiveDays } = req.query;

    let users = await prisma.user.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        _count: { select: { visits: true } },
        visits: { take: 1, orderBy: { visitedAt: 'desc' }, include: { service: { select: { name: true } } } },
      },
    });

    if (search) {
      const s = String(search).toLowerCase();
      users = users.filter(
        (u) => u.name.toLowerCase().includes(s) || u.wpNo.includes(String(search))
      );
    }

    if (dobMonth) {
      const m = parseInt(dobMonth, 10);
      if (!Number.isNaN(m)) {
        users = users.filter((u) => u.dob && getUtcMonth(u.dob) === m);
      }
    }

    if (dobDay) {
      const d = parseInt(dobDay, 10);
      if (!Number.isNaN(d)) {
        users = users.filter((u) => u.dob && getUtcDay(u.dob) === d);
      }
    }

    if (inactiveDays) {
      users = matchesInactive(users, inactiveDays);
    }

    return res.json(users);
  } catch (err) {
    return next(err);
  }
}

async function createUser(req, res, next) {
  try {
    const parsed = createUserSchema.parse(req.body);
    const user = await prisma.user.create({
      data: {
        name: parsed.name,
        wpNo: parsed.wpNo,
        dob: parsed.dob ? new Date(parsed.dob) : null,
        gender: parsed.gender || null,
        // explicit desk-side consent (decline stays plain no-consent — no fabricated opt-out)
        ...(parsed.marketingOptIn
          ? {
              marketingOptIn: true,
              marketingOptedInAt: new Date(),
              marketingOptInSource: 'SALON_DESK',
              consentVersion: 'v1',
            }
          : {}),
      },
    });
    if (parsed.marketingOptIn) {
      policy.audit('MARKETING_OPT_IN', { userId: user.id, source: 'SALON_DESK', actor: 'admin', context: 'customer_create' });
    }
    return res.status(201).json(user);
  } catch (err) {
    return next(err);
  }
}

async function getUser(req, res, next) {
  try {
    const user = await prisma.user.findUnique({
      where: { id: req.params.id },
      include: {
        visits: { orderBy: { visitedAt: 'desc' }, include: { service: { select: { name: true } } } },
      },
    });
    if (!user) return res.status(404).json({ error: 'User not found' });
    return res.json(user);
  } catch (err) {
    return next(err);
  }
}

async function updateUser(req, res, next) {
  try {
    const parsed = updateUserSchema.parse(req.body);
    const data = {};
    if (parsed.name !== undefined) data.name = parsed.name;
    if (parsed.wpNo !== undefined) data.wpNo = parsed.wpNo;
    if (parsed.dob !== undefined) data.dob = new Date(parsed.dob);
    if (parsed.gender !== undefined) data.gender = parsed.gender;
    if (parsed.lastVisitAt !== undefined) data.lastVisitAt = new Date(parsed.lastVisitAt);
    if (parsed.reengagementSent !== undefined) data.reengagementSent = parsed.reengagementSent;

    const user = await prisma.user.update({ where: { id: req.params.id }, data });
    return res.json(user);
  } catch (err) {
    return next(err);
  }
}

async function deleteUser(req, res, next) {
  try {
    const userId = req.params.id;

    await prisma.review.deleteMany({ where: { userId } });
    await prisma.messageLog.deleteMany({ where: { userId } });
    await prisma.visit.deleteMany({ where: { userId } });
    await prisma.user.delete({ where: { id: userId } });

    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
}

/* ---------- marketing consent (POST-only, JWT-protected) ---------- */
const consentSchema = z.object({
  marketingOptIn: z.boolean(),
  source: z.enum(CONSENT_SOURCES).optional().default('ADMIN'),
  consentVersion: z.string().max(20).optional(),
  reason: z.string().max(200).optional(),
});

function consentData(parsed) {
  if (parsed.marketingOptIn) {
    return {
      marketingOptIn: true,
      marketingOptedInAt: new Date(),
      marketingOptInSource: parsed.source,
      consentVersion: parsed.consentVersion || 'v1',
      marketingOptOutAt: null,
      marketingOptOutReason: null,
    };
  }
  return {
    marketingOptIn: false,
    marketingOptOutAt: new Date(),
    marketingOptOutReason: parsed.reason || 'ADMIN',
  };
}

async function setConsent(req, res, next) {
  try {
    const parsed = consentSchema.parse(req.body);
    const user = await prisma.user.findUnique({ where: { id: req.params.id } });
    if (!user) return res.status(404).json({ error: 'User not found' });

    const updated = await prisma.user.update({ where: { id: user.id }, data: consentData(parsed) });
    policy.audit(parsed.marketingOptIn ? 'MARKETING_OPT_IN' : 'MARKETING_OPT_OUT', {
      userId: user.id,
      source: parsed.source,
      actor: 'admin',
    });
    return res.json(updated);
  } catch (err) {
    return next(err);
  }
}

const bulkConsentSchema = z.object({
  marketingOptIn: z.boolean(),
  source: z.enum(CONSENT_SOURCES).optional(),
  userIds: z.array(z.string().min(1)).optional(), // omit = ALL customers
  consentVersion: z.string().max(20).optional(),
  reason: z.string().max(200).optional(),
});

async function bulkConsent(req, res, next) {
  try {
    const parsed = bulkConsentSchema.parse(req.body);
    const where = parsed.userIds && parsed.userIds.length ? { id: { in: parsed.userIds } } : {};
    // bulk opt-in is an explicit admin action (Q1-A) — source recorded, never silent
    const data = consentData({ ...parsed, source: parsed.source || 'SALON_DESK' });
    const result = await prisma.user.updateMany({ where, data });
    policy.audit(parsed.marketingOptIn ? 'MARKETING_OPT_IN' : 'MARKETING_OPT_OUT', {
      count: result.count,
      source: data.marketingOptInSource || 'ADMIN',
      actor: 'admin',
      scope: parsed.userIds && parsed.userIds.length ? 'selected' : 'all',
    });
    return res.json({ updated: result.count, marketingOptIn: parsed.marketingOptIn });
  } catch (err) {
    return next(err);
  }
}

module.exports = { listUsers, createUser, getUser, updateUser, deleteUser, setConsent, bulkConsent };
