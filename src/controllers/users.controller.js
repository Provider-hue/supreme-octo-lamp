const { z } = require('zod');
const { prisma } = require('../lib/prisma');

const dateSchema = z.string().refine((v) => !isNaN(Date.parse(v)), 'must be a valid ISO date');

const createUserSchema = z.object({
  name: z.string().min(1, 'name is required').max(200),
  wpNo: z.string().regex(/^\+?[1-9]\d{6,14}$/, 'Invalid phone number (E.164)'),
  dob: dateSchema.optional(),
  gender: z.string().max(20).optional(),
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
      },
    });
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
    const visitCount = await prisma.visit.count({ where: { userId: req.params.id } });
    if (visitCount > 0) {
      return res.status(400).json({ error: 'Cannot delete customer with visit history. Delete their visits first.' });
    }
    await prisma.user.delete({ where: { id: req.params.id } });
    return res.status(204).end();
  } catch (err) {
    return next(err);
  }
}

module.exports = { listUsers, createUser, getUser, updateUser, deleteUser };
