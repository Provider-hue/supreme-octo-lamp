const { prisma } = require('../lib/prisma');
const { sendMessage, renderTemplate, getStatus: getWhatsappStatus } = require('./whatsapp.service');

/* Drip broadcast: 1 message per tick (45-90s jitter), daily cap, IST send window.
   Progress is derived from MessageLog rows keyed by campaign.key — survives restarts. */

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MAX_ATTEMPTS_PER_USER = 2; // 1 send + 1 retry after a failure
const MAX_CONSECUTIVE_FAILS = 3; // auto-pause
const TICK_MIN_MS = 45000;
const TICK_JITTER_MS = 45000;
const DEFAULT_DAILY_CAP = parseInt(process.env.BROADCAST_DAILY_CAP || '250', 10);

let timer = null;
let ticking = false;

function istNow() {
  return new Date(Date.now() + IST_OFFSET_MS); // read wall-clock IST via getUTC* methods
}

function istMidnightUtc() {
  const n = istNow();
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()) - IST_OFFSET_MS);
}

function inSendWindow(campaign) {
  const h = istNow().getUTCHours();
  return h >= (campaign.startHourIST ?? 10) && h < (campaign.endHourIST ?? 20);
}

/* Active-first queue: most recent visitors first (never-visited last),
   skipping users already SENT for this campaign or attempted twice. */
async function buildQueue(key) {
  const users = await prisma.user.findMany({
    orderBy: [{ lastVisitAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
    select: { id: true, name: true, wpNo: true },
  });
  const logs = await prisma.messageLog.findMany({
    where: { templateName: key },
    select: { userId: true, status: true },
  });

  const attempts = {};
  const sentSet = new Set();
  const attemptedSet = new Set();
  for (const l of logs) {
    attempts[l.userId] = (attempts[l.userId] || 0) + 1;
    attemptedSet.add(l.userId);
    if (l.status === 'SENT') sentSet.add(l.userId);
  }

  const pending = users.filter(
    (u) => u.wpNo && !sentSet.has(u.id) && (attempts[u.id] || 0) < MAX_ATTEMPTS_PER_USER
  );
  return { pending, audience: users.length, sentCount: sentSet.size, attemptedCount: attemptedSet.size };
}

async function activeCampaign() {
  let c = await prisma.broadcastCampaign.findFirst({
    where: { status: 'RUNNING' },
    orderBy: { createdAt: 'desc' },
  });
  if (!c) {
    c = await prisma.broadcastCampaign.findFirst({
      where: { status: 'PAUSED' },
      orderBy: { createdAt: 'desc' },
    });
  }
  if (!c) {
    c = await prisma.broadcastCampaign.findFirst({ orderBy: { createdAt: 'desc' } });
  }
  return c;
}

/* ---------- one drip tick ---------- */
async function tick() {
  if (ticking) return { skipped: true, reason: 'busy' };
  ticking = true;
  try {
    const campaign = await prisma.broadcastCampaign.findFirst({
      where: { status: 'RUNNING' },
      orderBy: { createdAt: 'desc' },
    });
    if (!campaign) return { skipped: true, reason: 'no-campaign' };

    if (!inSendWindow(campaign)) return { skipped: true, reason: 'outside-window' };

    if (campaign.consecutiveFails >= MAX_CONSECUTIVE_FAILS) {
      await prisma.broadcastCampaign.update({
        where: { id: campaign.id },
        data: { status: 'PAUSED' },
      });
      return { skipped: true, reason: 'auto-paused', id: campaign.id };
    }

    const todayCount = await prisma.messageLog.count({
      where: { templateName: campaign.key, sentAt: { gte: istMidnightUtc() } },
    });
    if (todayCount >= campaign.dailyCap) return { skipped: true, reason: 'daily-cap' };

    const { pending } = await buildQueue(campaign.key);
    if (pending.length === 0) {
      await prisma.broadcastCampaign.update({
        where: { id: campaign.id },
        data: { status: 'COMPLETED', completedAt: new Date() },
      });
      return { skipped: true, reason: 'completed', id: campaign.id };
    }

    const user = pending[0];
    const text = await renderTemplate(campaign.message, [user.name]);
    const result = await sendMessage(user.wpNo, text, 'MANUAL', user.id, campaign.key);

    if (result.status === 'SENT') {
      if (campaign.consecutiveFails !== 0) {
        await prisma.broadcastCampaign.update({
          where: { id: campaign.id },
          data: { consecutiveFails: 0 },
        });
      }
      return { sent: true, to: user.wpNo };
    }

    if (result.status === 'FAILED') {
      const fails = campaign.consecutiveFails + 1;
      const data = { consecutiveFails: fails };
      if (fails >= MAX_CONSECUTIVE_FAILS) data.status = 'PAUSED';
      await prisma.broadcastCampaign.update({ where: { id: campaign.id }, data });
      return { failed: true, reason: result.errorMessage, autoPaused: fails >= MAX_CONSECUTIVE_FAILS };
    }

    // SKIPPED (MESSAGING_STATUS=0): not logged, user stays queued, retry next tick
    return { skipped: true, reason: 'messaging-off' };
  } finally {
    ticking = false;
  }
}

/* ---------- loop (in-process, no infra) ---------- */
function scheduleNext() {
  const delay = TICK_MIN_MS + Math.floor(Math.random() * TICK_JITTER_MS); // 45-90s
  timer = setTimeout(async () => {
    try {
      const r = await tick();
      if (r && !r.skipped && process.env.NODE_ENV !== 'production') {
        console.log('broadcast tick', r);
      }
    } catch (e) {
      console.error('broadcast tick error', e?.message || e);
    }
    scheduleNext();
  }, delay);
}

function startBroadcastLoop() {
  if (timer) return;
  scheduleNext();
  console.log('Broadcast drip loop started (45-90s interval)');
}

/* ---------- admin API helpers ---------- */
async function getStatus() {
  const campaign = await activeCampaign();
  if (!campaign) return { campaign: null, whatsapp: getWhatsappStatus().status };

  const { audience, sentCount, pending } = await buildQueue(campaign.key);
  const todayCount = await prisma.messageLog.count({
    where: { templateName: campaign.key, sentAt: { gte: istMidnightUtc() } },
  });

  return {
    campaign: {
      id: campaign.id,
      label: campaign.label,
      status: campaign.status,
      message: campaign.message,
      dailyCap: campaign.dailyCap,
      startHourIST: campaign.startHourIST,
      endHourIST: campaign.endHourIST,
      consecutiveFails: campaign.consecutiveFails,
      createdAt: campaign.createdAt,
      completedAt: campaign.completedAt,
      audience,
      sent: sentCount,
      remaining: pending.length,
      todayCount,
      inWindow: inSendWindow(campaign),
    },
    whatsapp: getWhatsappStatus().status,
  };
}

async function start({ message, label, dailyCap }) {
  const existing = await prisma.broadcastCampaign.findFirst({
    where: { status: { in: ['RUNNING', 'PAUSED'] } },
    orderBy: { createdAt: 'desc' },
  });
  if (existing) {
    const err = new Error('A broadcast is already active — Stop it first');
    err.statusCode = 409;
    throw err;
  }

  const campaign = await prisma.broadcastCampaign.create({
    data: {
      key: `bc_${Date.now()}`,
      label: label || `Offer ${new Date().toLocaleDateString('en-IN')}`,
      message,
      dailyCap: dailyCap || DEFAULT_DAILY_CAP,
    },
  });
  return campaign;
}

async function setStatus(action) {
  // action: pause | resume | stop — all operate on an active (RUNNING/PAUSED) campaign
  const campaign = await prisma.broadcastCampaign.findFirst({
    where: { status: { in: ['RUNNING', 'PAUSED'] } },
    orderBy: { createdAt: 'desc' },
  });
  if (!campaign) {
    const err = new Error('No active broadcast');
    err.statusCode = 404;
    throw err;
  }

  const data =
    action === 'pause'
      ? { status: 'PAUSED' }
      : action === 'resume'
        ? { status: 'RUNNING', consecutiveFails: 0 }
        : { status: 'CANCELLED', completedAt: new Date() };

  return prisma.broadcastCampaign.update({ where: { id: campaign.id }, data });
}

module.exports = { startBroadcastLoop, tick, getStatus, start, setStatus, _internals: { istNow, istMidnightUtc, inSendWindow } };
