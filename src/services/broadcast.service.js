const { prisma } = require('../lib/prisma');
const { sendMessage, sendImageMessage, renderTemplate, getStatus: getWhatsappStatus } = require('./whatsapp.service');
const policy = require('./policy.service');

/* Drip broadcast: 1 message per tick (45-90s jitter), daily cap, IST send window.
   Progress is derived from MessageLog rows keyed by campaign.key — survives restarts.
   Optional banner (imageData BYTEA) rides as image+caption; auto-deleted 24h after
   the campaign reaches a terminal status. */

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const MAX_ATTEMPTS_PER_USER = 2; // 1 send + 1 retry after a failure
const MAX_CONSECUTIVE_FAILS = 3; // auto-pause
const TICK_MIN_MS = 45000;
const TICK_JITTER_MS = 45000;
const DEFAULT_DAILY_CAP = parseInt(process.env.BROADCAST_DAILY_CAP || '250', 10);
const MAX_IMAGE_BYTES = 1024 * 1024; // 1MB hard cap
const BANNER_DELETE_AFTER_MS = 24 * 60 * 60 * 1000; // 24h after terminal status

function httpError(statusCode, message) {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
}

/* base64 (raw or dataURL) -> Buffer; validates magic bytes + size */
function decodeAndValidateImage(b64) {
  let s = String(b64 || '');
  const m = s.match(/^data:image\/(?:jpeg|png);base64,([\s\S]*)$/i);
  if (m) s = m[1];
  s = s.replace(/\s/g, '');
  if (!s) throw httpError(400, 'Image data is empty');
  const buf = Buffer.from(s, 'base64');
  if (!buf.length) throw httpError(400, 'Image could not be decoded');
  if (buf.length > MAX_IMAGE_BYTES) throw httpError(400, 'Image too large (max 1MB after resize)');
  const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
  if (!isJpeg && !isPng) throw httpError(400, 'Only real JPEG or PNG images are allowed');
  return buf;
}

function isBannerCleanupDue(campaign, now = Date.now()) {
  return (
    !!campaign.imageData &&
    (campaign.status === 'COMPLETED' || campaign.status === 'CANCELLED') &&
    !!campaign.completedAt &&
    now - new Date(campaign.completedAt).getTime() >= BANNER_DELETE_AFTER_MS
  );
}

async function cleanupExpiredBanners() {
  const due = await prisma.broadcastCampaign.findMany({
    where: {
      status: { in: ['COMPLETED', 'CANCELLED'] },
      imageData: { not: null },
      completedAt: { lt: new Date(Date.now() - BANNER_DELETE_AFTER_MS) },
    },
    select: { id: true },
  });
  if (due.length) {
    await prisma.broadcastCampaign.updateMany({
      where: { id: { in: due.map((c) => c.id) } },
      data: { imageData: null, imageName: null },
    });
    console.log(`Banner cleanup: cleared ${due.length} expired banner(s)`);
  }
  return due.length;
}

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
   skipping users already SENT, already SKIP-recorded (policy) for this campaign,
   or attempted twice. */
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
  const skipSet = new Set();
  for (const l of logs) {
    if (l.status === 'SKIPPED') {
      skipSet.add(l.userId); // policy skip → not retried this campaign
      continue;
    }
    attempts[l.userId] = (attempts[l.userId] || 0) + 1; // SENT or FAILED = real attempt
    if (l.status === 'SENT') sentSet.add(l.userId);
  }

  const pending = users.filter(
    (u) => u.wpNo && !sentSet.has(u.id) && !skipSet.has(u.id) && (attempts[u.id] || 0) < MAX_ATTEMPTS_PER_USER
  );
  return { pending, audience: users.length, sentCount: sentSet.size, skippedCount: skipSet.size };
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
    await cleanupExpiredBanners();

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

    // daily cap counts real transport attempts only — policy SKIPPED rows don't count
    const todayCount = await prisma.messageLog.count({
      where: {
        templateName: campaign.key,
        status: { in: ['SENT', 'FAILED'] },
        sentAt: { gte: istMidnightUtc() },
      },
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
    const opts = { triggerType: 'MANUAL', userId: user.id, templateName: campaign.key, messageType: 'MARKETING' };
    const result = campaign.imageData
      ? await sendImageMessage(user.wpNo, campaign.imageData, text, opts)
      : await sendMessage(user.wpNo, text, opts);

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
/* Fan-out: evaluate intrinsic policy (consent/suppression/number/frequency) for the
   whole audience once at campaign start → durable SKIPPED records with reasons.
   Transient checks (kill switches, connection, campaign state) stay send-time. */
async function writeCampaignSkips(campaign) {
  try {
    const users = await prisma.user.findMany({
      select: { id: true, wpNo: true, marketingOptIn: true, marketingOptOutAt: true, marketingSuppressed: true, lastMarketingSentAt: true },
    });
    const counts = await policy.getMarketingCounts30d(users.map((u) => u.id));
    const existing = await prisma.messageLog.findMany({
      where: { templateName: campaign.key, status: 'SKIPPED' },
      select: { userId: true },
    });
    const already = new Set(existing.map((r) => r.userId));
    let skipped = 0;
    const byReason = {};
    for (const u of users) {
      if (already.has(u.id)) continue;
      // no prior sends on healthy query → 0; DB-error sentinel (-1) stays and blocks
      const count30d = counts[u.id] === undefined ? 0 : counts[u.id];
      const v = policy.evaluateMarketing({ user: u, campaign: null, marketing30d: count30d });
      if (!v.allowed && policy.isPermanentReason(v.reason)) {
        await prisma.messageLog.create({
          data: {
            userId: u.id,
            templateName: campaign.key,
            triggerType: 'MANUAL',
            status: 'SKIPPED',
            messageType: 'MARKETING',
            errorMessage: v.reason,
          },
        });
        skipped += 1;
        byReason[v.reason] = (byReason[v.reason] || 0) + 1;
      }
    }
    if (skipped) policy.audit('CAMPAIGN_FANOUT_SKIPPED', { campaign: campaign.key, skipped, byReason });
    return { skipped, byReason };
  } catch (e) {
    // send-time gate still fail-closes per message
    console.error('campaign fan-out evaluation failed', e?.message || e);
    return { skipped: 0, error: true };
  }
}

async function getStatus() {
  const campaign = await activeCampaign();
  const marketingOn = await policy.isMarketingGloballyOn().catch(() => false);
  const thankYouOn = await policy.isThankYouDbOn().catch(() => false);
  const whatsappState = {
    whatsapp: getWhatsappStatus().status,
    marketing: marketingOn ? 'on' : 'off',
    marketingEnv: policy.isMarketingEnvOn() ? 'on' : 'off',
    thankYou: thankYouOn ? 'on' : 'off',
    messaging: String(process.env.MESSAGING_STATUS ?? '1').trim() !== '0' ? 'on' : 'off',
  };
  if (!campaign) return { campaign: null, ...whatsappState };

  const { audience, sentCount, pending, skippedCount } = await buildQueue(campaign.key);
  const todayCount = await prisma.messageLog.count({
    where: { templateName: campaign.key, status: { in: ['SENT', 'FAILED'] }, sentAt: { gte: istMidnightUtc() } },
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
      skipped: skippedCount,
      remaining: pending.length,
      todayCount,
      inWindow: inSendWindow(campaign),
      hasImage: !!campaign.imageData,
      imageName: campaign.imageName,
    },
    ...whatsappState,
  };
}

async function start({ message, label, dailyCap, imageBase64, imageName }) {
  // validate banner before touching the DB
  let imageData = null;
  if (imageBase64) imageData = decodeAndValidateImage(imageBase64);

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
      imageData,
      imageName: imageData ? String(imageName || 'banner.jpg').slice(0, 200) : null,
    },
  });

  // consent fan-out FIRST: pre-record policy skips for the whole audience so the
  // drip only iterates eligible customers (send-time gate re-checks everything).
  await writeCampaignSkips(campaign);

  // send-first flow: fire one message immediately instead of waiting for the
  // next scheduled cycle; afterwards the loop keeps its wait → send rhythm.
  // Same gates apply (window/cap/fails); ticking guard prevents double-fire.
  setImmediate(() => {
    tick().catch((e) => console.error('instant broadcast tick error', e?.message || e));
  });

  return campaign;
}

/* attach / replace / remove banner on the active (RUNNING/PAUSED) campaign */
async function setBanner({ imageBase64, imageName, remove }) {
  // validate input before touching the DB
  const buf = remove ? null : decodeAndValidateImage(imageBase64);

  const campaign = await prisma.broadcastCampaign.findFirst({
    where: { status: { in: ['RUNNING', 'PAUSED'] } },
    orderBy: { createdAt: 'desc' },
  });
  if (!campaign) throw httpError(404, 'No active broadcast — start one first, or attach the banner when starting');

  if (remove) {
    await prisma.broadcastCampaign.update({
      where: { id: campaign.id },
      data: { imageData: null, imageName: null },
    });
    return { removed: true };
  }

  await prisma.broadcastCampaign.update({
    where: { id: campaign.id },
    data: { imageData: buf, imageName: String(imageName || 'banner.jpg').slice(0, 200) },
  });
  return { attached: true, imageName: String(imageName || 'banner.jpg').slice(0, 200) };
}

/* banner bytes for display (active campaign, else latest) */
async function getBanner() {
  const campaign = await activeCampaign();
  if (!campaign || !campaign.imageData) return null;
  return { buffer: campaign.imageData, name: campaign.imageName || 'banner.jpg' };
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

module.exports = {
  startBroadcastLoop,
  tick,
  getStatus,
  start,
  setStatus,
  setBanner,
  getBanner,
  _internals: {
    istNow,
    istMidnightUtc,
    inSendWindow,
    decodeAndValidateImage,
    isBannerCleanupDue,
    cleanupExpiredBanners,
    writeCampaignSkips,
    buildQueue,
  },
};
