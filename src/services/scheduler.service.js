const { prisma } = require('../lib/prisma');
const { sendTemplateMessage } = require('./whatsapp.service');

const BIRTHDAY_TEMPLATE = process.env.WHATSAPP_BIRTHDAY_TEMPLATE || 'birthday_wish';
const REENGAGEMENT_TEMPLATE = process.env.WHATSAPP_REENGAGEMENT_TEMPLATE || 'reengagement_nudge';
const REENGAGEMENT_DAYS = parseInt(process.env.REENGAGEMENT_DAYS || '30', 10);

function getUtcParts(date) {
  const d = new Date(date);
  return { month: d.getUTCMonth() + 1, day: d.getUTCDate(), year: d.getUTCFullYear() };
}

async function runBirthdayCheck() {
  const now = new Date();
  const { month, day, year } = getUtcParts(now);

  const candidates = await prisma.user.findMany({
    where: {
      dob: { not: null },
      OR: [{ lastBirthdayYear: null }, { lastBirthdayYear: { not: year } }],
    },
  });

  const toSend = candidates.filter((u) => {
    const p = getUtcParts(u.dob);
    return p.month === month && p.day === day;
  });

  let sent = 0;
  let failed = 0;

  await Promise.all(
    toSend.map(async (u) => {
      const result = await sendTemplateMessage(u.wpNo, BIRTHDAY_TEMPLATE, [u.name], 'BIRTHDAY_AUTO', u.id);
      if (result.status === 'SENT') {
        await prisma.user.update({ where: { id: u.id }, data: { lastBirthdayYear: year } });
        sent += 1;
      } else {
        failed += 1;
      }
    })
  );

  return { total: toSend.length, sent, failed };
}

async function runReengagementCheck() {
  const cutoff = new Date(Date.now() - REENGAGEMENT_DAYS * 24 * 60 * 60 * 1000);

  const toSend = await prisma.user.findMany({
    where: {
      reengagementSent: false,
      lastVisitAt: { lte: cutoff },
    },
  });

  let sent = 0;
  let failed = 0;

  await Promise.all(
    toSend.map(async (u) => {
      const result = await sendTemplateMessage(u.wpNo, REENGAGEMENT_TEMPLATE, [u.name], 'REENGAGEMENT_AUTO', u.id);
      if (result.status === 'SENT') {
        await prisma.user.update({ where: { id: u.id }, data: { reengagementSent: true } });
        sent += 1;
      } else {
        failed += 1;
      }
    })
  );

  return { total: toSend.length, sent, failed };
}

module.exports = { runBirthdayCheck, runReengagementCheck };
