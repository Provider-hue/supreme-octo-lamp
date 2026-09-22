const { z } = require('zod');
const { prisma } = require('../lib/prisma');

const createReviewSchema = z.object({
  userId: z.string().min(1),
  serviceId: z.string().min(1),
  rating: z.number().int().min(1).max(5),
  comment: z.string().max(2000).optional(),
});

async function createReview(req, res, next) {
  try {
    const parsed = createReviewSchema.parse(req.body);

    const user = await prisma.user.findUnique({ where: { id: parsed.userId } });
    if (!user) return res.status(400).json({ error: 'Invalid userId' });

    const service = await prisma.service.findUnique({ where: { id: parsed.serviceId } });
    if (!service) return res.status(400).json({ error: 'Invalid serviceId' });

    const review = await prisma.review.create({
      data: {
        userId: parsed.userId,
        serviceId: parsed.serviceId,
        rating: parsed.rating,
        comment: parsed.comment,
      },
    });
    return res.status(201).json(review);
  } catch (err) {
    return next(err);
  }
}

async function listReviews(req, res, next) {
  try {
    const { serviceId } = req.query;
    const where = serviceId ? { serviceId } : undefined;
    const reviews = await prisma.review.findMany({ where, orderBy: { createdAt: 'desc' } });
    return res.json(reviews);
  } catch (err) {
    return next(err);
  }
}

module.exports = { createReview, listReviews };
