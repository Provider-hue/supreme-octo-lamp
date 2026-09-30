const { prisma } = require('../lib/prisma');

/* Central marketing policy gate — FAIL CLOSED.
   Every MARKETING send must pass evaluateMarketing() / evaluateMarketingForUser().
   Intrinsic checks only (consent/suppression/number/frequency); transient checks
   (kill switches, connection) live in whatsapp.service.deliver(). */

const MIN_INTERVAL_HOURS = parseInt(process.env.MARKETING_MIN_INTERVAL_HOURS || '168', 10); // 7 days
const MAX_30D = parseInt(process.env.MARKETING_MAX_MESSAGES_30D || '4', 10);
const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

const REASON = {
  MESSAGING_DISABLED: 'MESSAGING_DISABLED',
  MARKETING_DISABLED: 'MARKETING_DISABLED',
  INVALID_RECIPIENT: 'INVALID_RECIPIENT',
  NO_MARKETING_CONSENT: 'NO_MARKETING_CONSENT',
  MARKETING_OPTED_OUT: 'MARKETING_OPTED_OUT',
  CUSTOMER_SUPPRESSED: 'CUSTOMER_SUPPRESSED',
  CAMPAIGN_DISABLED: 'CAMPAIGN_DISABLED',
  FREQUENCY_LIMIT: 'FREQUENCY_LIMIT',
  POLICY_EVALUATION_FAILED: 'POLICY_EVALUATION_FAILED',
  UNKNOWN_MESSAGE_TYPE: 'UNKNOWN_MESSAGE_TYPE',
};

/* reasons that never change on their own during a campaign → log as SKIPPED, stop retrying */
const PERMANENT_REASONS = new Set([
  REASON.INVALID_RECIPIENT,
  REASON.NO_MARKETING_CONSENT,
  REASON.MARKETING_OPTED_OUT,
  REASON.CUSTOMER_SUPPRESSED,
  REASON.FREQUENCY_LIMIT,
]);

function isPermanentReason(reason) {
  return PERMANENT_REASONS.has(reason);
}

function audit(evt, fields) {
  // structured audit line (no message content, no credentials)
  console.log(JSON.stringify({ evt, ts: new Date().toISOString(), ...fields }));
}

/* ---------- kill switches ---------- */
/* env MARKETING_STATUS=0 forces marketing off regardless of DB toggle (AND semantics) */
function isMarketingEnvOn() {
  return String(process.env.MARKETING_STATUS ?? '1').trim() !== '0';
}

let dbCache = { value: null, at: 0 };
const DB_CACHE_MS = 15000;

async function isMarketingDbOn() {
  try {
    const now = Date.now();
    if (dbCache.value !== null && now - dbCache.at < DB_CACHE_MS) return dbCache.value;
    const row = await prisma.appSetting.findUnique({ where: { key: 'marketingStatus' } });
    dbCache = { value: row ? row.value !== 'off' : true, at: now };
    return dbCache.value;
  } catch (e) {
    // DB unavailable → marketing OFF (fail closed), transactional unaffected
    console.error('marketing toggle check failed (fail-closed)', e?.message || e);
    return false;
  }
}

async function isMarketingGloballyOn() {
  if (!isMarketingEnvOn()) return false;
  return isMarketingDbOn();
}

async function setMarketingGlobally(on) {
  await prisma.appSetting.upsert({
    where: { key: 'marketingStatus' },
    create: { key: 'marketingStatus', value: on ? 'on' : 'off' },
    update: { value: on ? 'on' : 'off' },
  });
  dbCache = { value: null, at: 0 };
  audit(on ? 'MARKETING_ENABLED' : 'MARKETING_DISABLED', { actor: 'ADMIN' });
  return on;
}

function invalidateToggleCache() {
  dbCache = { value: null, at: 0 };
}

/* ---------- thank-you switch (dashboard, instant, no redeploy) ----------
   AppSetting.thankYouStatus: missing row = ON (default), 'off' = OFF.
   DB error -> OFF (fail-closed): a skipped thank-you is recoverable,
   an unwanted message is not. No cache -> dashboard flips apply instantly. */
async function isThankYouDbOn() {
  try {
    const row = await prisma.appSetting.findUnique({ where: { key: 'thankYouStatus' } });
    return row ? row.value !== 'off' : true;
  } catch (e) {
    console.error('thank-you toggle check failed (fail-closed)', e?.message || e);
    return false;
  }
}

async function setThankYouGlobally(on) {
  await prisma.appSetting.upsert({
    where: { key: 'thankYouStatus' },
    create: { key: 'thankYouStatus', value: on ? 'on' : 'off' },
    update: { value: on ? 'on' : 'off' },
  });
  audit(on ? 'THANK_YOU_ENABLED' : 'THANK_YOU_DISABLED', { actor: 'ADMIN' });
  return on;
}

/* ---------- recipient sanity (mirrors toJid normalization) ---------- */
function isValidPhone(wpNo) {
  let digits = String(wpNo || '').replace(/\D/g, '');
  if (!digits) return false;
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 12 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 10) digits = '91' + digits;
  // normalized E.164 length (India = 12); reject obviously invalid
  return digits.length >= 12 && digits.length <= 15;
}

/* ---------- the gate (synchronous core) ----------
   marketing30d: number (count of SENT marketing msgs in last 30d) — REQUIRED.
   Pass null/undefined → POLICY_EVALUATION_FAILED (fail closed). */
function evaluateMarketing({ user, campaign, marketing30d }) {
  try {
    if (!user || !user.id) return { allowed: false, reason: REASON.INVALID_RECIPIENT };
    if (!isValidPhone(user.wpNo)) return { allowed: false, reason: REASON.INVALID_RECIPIENT };
    if (user.marketingOptOutAt) return { allowed: false, reason: REASON.MARKETING_OPTED_OUT };
    if (user.marketingOptIn !== true) return { allowed: false, reason: REASON.NO_MARKETING_CONSENT };
    if (user.marketingSuppressed) return { allowed: false, reason: REASON.CUSTOMER_SUPPRESSED };

    if (marketing30d === null || marketing30d === undefined || typeof marketing30d !== 'number' || marketing30d < 0) {
      return { allowed: false, reason: REASON.POLICY_EVALUATION_FAILED };
    }
    if (marketing30d >= MAX_30D) return { allowed: false, reason: REASON.FREQUENCY_LIMIT };

    if (user.lastMarketingSentAt) {
      const last = new Date(user.lastMarketingSentAt).getTime();
      if (Date.now() - last < MIN_INTERVAL_HOURS * 60 * 60 * 1000) {
        return { allowed: false, reason: REASON.FREQUENCY_LIMIT };
      }
    }

    // campaign state is transient (may resume) → non-permanent
    if (campaign && campaign.status && campaign.status !== 'RUNNING') {
      return { allowed: false, reason: REASON.CAMPAIGN_DISABLED };
    }

    return { allowed: true, reason: null };
  } catch (e) {
    return { allowed: false, reason: REASON.POLICY_EVALUATION_FAILED, error: e?.message };
  }
}

/* ---------- helpers needing DB ---------- */
async function getMarketingCounts30d(userIds) {
  const map = {};
  if (!userIds || !userIds.length) return map;
  try {
    const since = new Date(Date.now() - THIRTY_DAYS_MS);
    const rows = await prisma.messageLog.findMany({
      where: { userId: { in: userIds }, status: 'SENT', messageType: 'MARKETING', sentAt: { gte: since } },
      select: { userId: true },
    });
    for (const r of rows) map[r.userId] = (map[r.userId] || 0) + 1;
  } catch (e) {
    // fail closed: unknown counts → mark every user as -1 so callers block
    console.error('getMarketingCounts30d failed (fail-closed)', e?.message || e);
    for (const id of userIds) map[id] = -1;
  }
  return map;
}

async function evaluateMarketingForUser(user, campaign) {
  const counts = await getMarketingCounts30d(user && user.id ? [user.id] : []);
  let n = null;
  if (user && user.id) {
    // no rows for this user on a healthy query = zero marketing sends → 0.
    // -1 sentinel (DB error) survives here and blocks fail-closed.
    n = counts[user.id] === undefined ? 0 : counts[user.id];
  }
  return evaluateMarketing({ user, campaign, marketing30d: n });
}

module.exports = {
  REASON,
  isPermanentReason,
  audit,
  isMarketingEnvOn,
  isMarketingDbOn,
  isMarketingGloballyOn,
  setMarketingGlobally,
  isThankYouDbOn,
  setThankYouGlobally,
  invalidateToggleCache,
  isValidPhone,
  evaluateMarketing,
  evaluateMarketingForUser,
  getMarketingCounts30d,
  MIN_INTERVAL_HOURS,
  MAX_30D,
};
