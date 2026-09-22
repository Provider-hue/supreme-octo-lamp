const { prisma } = require('../lib/prisma');

async function getSummary(req, res, next) {
  try {
    const users = await prisma.user.count();
    const visits = await prisma.visit.count();
    const services = await prisma.service.count({ where: { active: true } });
    const reviews = await prisma.review.count();
    const revenue = await prisma.visit.aggregate({ _sum: { price: true } });

    return res.json({
      users,
      visits,
      services,
      reviews,
      totalEarned: revenue._sum.price || 0,
    });
  } catch (err) {
    console.error('SUMMARY ERROR:', err);
    return next(err);
  }
}

module.exports = { getSummary };
