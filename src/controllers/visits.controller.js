const { z } = require('zod');
const { prisma } = require('../lib/prisma');
const { sendThankYou } = require('../services/whatsapp.service');

const createVisitSchema = z.object({
  userId: z.string().min(1),
  serviceId: z.string().min(1).optional(),
  price: z.number().int().min(0).optional(),
  notes: z.string().max(2000).optional(),
  visitedAt: z.string().refine((v) => !isNaN(Date.parse(v)), 'visitedAt must be a valid ISO date').optional(),
});

async function listVisits(req, res, next) {
  try {
    const take = req.query.limit ? parseInt(req.query.limit, 10) : 200;
    const visits = await prisma.visit.findMany({
      take,
      orderBy: { visitedAt: 'desc' },
      include: {
        user: { select: { id: true, name: true, wpNo: true } },
        service: { select: { id: true, name: true, category: true } },
      },
    });
    return res.json(visits);
  } catch (err) {
    return next(err);
  }
}

async function createVisit(req, res, next) {
  try {
    const parsed = createVisitSchema.parse(req.body);

    const user = await prisma.user.findUnique({ where: { id: parsed.userId } });
    if (!user) return res.status(400).json({ error: 'Invalid userId' });

    if (parsed.serviceId) {
      const service = await prisma.service.findUnique({ where: { id: parsed.serviceId } });
      if (!service) return res.status(400).json({ error: 'Invalid serviceId' });
    }

    const visitedAt = parsed.visitedAt ? new Date(parsed.visitedAt) : new Date();

    const visit = await prisma.visit.create({
      data: {
        userId: parsed.userId,
        serviceId: parsed.serviceId || null,
        price: parsed.price,
        notes: parsed.notes,
        visitedAt,
      },
    });

    await prisma.user.update({
      where: { id: parsed.userId },
      data: { lastVisitAt: visitedAt, reengagementSent: false },
    });

    let serviceName = null;
    if (parsed.serviceId) {
      const svc = await prisma.service.findUnique({ where: { id: parsed.serviceId }, select: { name: true } });
      serviceName = svc?.name || null;
    }
    const visitCount = await prisma.visit.count({ where: { userId: parsed.userId } });
    const { getStatus } = require('../services/whatsapp.service');
    if (getStatus().status === 'connected') {
      sendThankYou(user, serviceName, visitCount).catch((e) => console.error('Thank-you send failed', e?.message || e));
    }

    return res.status(201).json(visit);
  } catch (err) {
    console.error('VISIT CREATE ERROR:', err);
    return next(err);
  }
}

module.exports = { listVisits, createVisit };
