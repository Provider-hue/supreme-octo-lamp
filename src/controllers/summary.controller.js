const { prisma } = require('../lib/prisma');

async function getSummary(req, res, next) {
  try {
    const [users, visits, services, reviews, revenue] = await Promise.all([
      prisma.user.count(),
      prisma.visit.count(),
      prisma.service.count({ where: { active: true } }),
      prisma.review.count(),
      prisma.visit.aggregate({ _sum: { price: true } }),
    ]);
    return res.json({
      users,
      visits,
      services,
      reviews,
      totalEarned: revenue._sum.price || 0,
    });
  } catch (err) {
    return next(err);
  }
}

module.exports = { getSummary };
