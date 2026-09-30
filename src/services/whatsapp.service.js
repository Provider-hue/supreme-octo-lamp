const path = require('path');
const fs = require('fs');
const QRCode = require('qrcode');
const pino = require('pino');
const { prisma } = require('../lib/prisma');
const policy = require('./policy.service');
const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
} = require('@whiskeysockets/baileys');

const SALON_NAME = process.env.SALON_NAME || 'EQUALS UNISEX SALON';
const OFFER_DETAILS = process.env.OFFER_DETAILS || '20% OFF on any service';
const BOOKING_NOTE = process.env.BOOKING_NOTE || 'Contact us to book your appointment';

const SESSION_DIR = process.env.WA_SESSION_DIR || path.join(__dirname, '..', '..', '.wa_session');
const SEND_DELAY_MS = parseInt(process.env.WA_SEND_DELAY_MS || '2500', 10);

// Global messaging kill-switch: MESSAGING_STATUS=1 (default) on, 0 = block all sends
function isMessagingOn() {
  return String(process.env.MESSAGING_STATUS ?? '1').trim() !== '0';
}

/* ---------- message classification ----------
   Every send must declare a type; unknown/missing type is BLOCKED in deliver().
   System templates are classified explicitly here (content-based, not key-based):
   birthday/reengagement contain offers → MARKETING; thank-yous are service msgs. */
const MESSAGE_TYPES = new Set(['MARKETING', 'TRANSACTIONAL', 'CUSTOMER_INITIATED']);

const SYSTEM_TEMPLATE_TYPES = {
  birthday_wish: 'MARKETING', // builtin body includes a discount offer
  reengagement_nudge: 'MARKETING', // win-back promo
  default_offer: 'MARKETING',
  thank_you: 'TRANSACTIONAL',
  thank_you_review: 'TRANSACTIONAL',
};

async function resolveTemplateType(templateName) {
  if (SYSTEM_TEMPLATE_TYPES[templateName]) return SYSTEM_TEMPLATE_TYPES[templateName];
  try {
    const t = await prisma.messageTemplate.findUnique({ where: { key: templateName } });
    if (t && (t.templateType === 'MARKETING' || t.templateType === 'TRANSACTIONAL')) return t.templateType;
  } catch (_) {
    /* fall through → null (caller must declare type explicitly) */
  }
  return null;
}

let sock = null;
let status = 'disconnected'; // disconnected | connecting | qr | connected
let qrDataUrl = null;
let starting = false;
let startPromise = null;

/* ---------- queue ---------- */
const queue = [];
let queueRunning = false;

function toJid(wpNo) {
  let digits = String(wpNo || '').replace(/\D/g, '');
  if (!digits) return null;
  if (digits.length === 10) digits = '91' + digits;
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 12 && digits.startsWith('0')) digits = digits.slice(1);
  return digits + '@s.whatsapp.net';
}

function fmtOfferDate() {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

function fillPlaceholders(text, vars) {
  let out = String(text || '');
  Object.keys(vars).forEach((k) => {
    out = out.split(`{${k}}`).join(String(vars[k] != null ? vars[k] : ''));
  });
  return out;
}

function builtinTemplate(templateName, vars) {
  switch (templateName) {
    case 'birthday_wish':
      return [
        `Happy Birthday, ${vars.name}! 🎂`,
        `${SALON_NAME} wishes you a wonderful year ahead.`,
        `Gift for you: ${vars.offer} — valid till ${vars.date}.`,
        `Make your day special with us! ✨`,
      ].join('\n');
    case 'reengagement_nudge':
      return [
        `Hi ${vars.name}, it's been a while! 💇`,
        `Your favourite chair at ${SALON_NAME} is waiting.`,
        `Come by this week — something special is on us. 💙`,
      ].join('\n');
    case 'thank_you':
      return [
        `Thank you, ${vars.name}! 🙏`,
        `Loved having you at ${SALON_NAME} today. Hope you loved your ${vars.service}!`,
        `See you soon. 💙`,
      ].join('\n');
    case 'thank_you_review':
      return [
        `Thanks for visiting us today, ${vars.name}! ✨`,
        `Glad you liked your ${vars.service}.`,
        `A quick Google review would mean a lot to us! 🙏`,
      ].join('\n');
    case 'default_offer':
      return [
        `Hello ${vars.name} 👋`,
        ``,
        `We have a special offer for you at ${SALON_NAME}.`,
        `Get ${vars.offer} on your next visit.`,
        `Offer valid till ${vars.date}.`,
        ``,
        `Contact us to book your appointment. ✨`,
      ].join('\n');
    default:
      return null;
  }
}

async function renderTemplate(templateName, params = []) {
  const name = params[0] != null ? String(params[0]) : '';
  const service = params[1] != null ? String(params[1]) : 'service';
  const vars = {
    name,
    service,
    salon: SALON_NAME,
    offer: OFFER_DETAILS,
    date: fmtOfferDate(),
    0: name,
    1: service,
  };

  try {
    const dbTpl = await prisma.messageTemplate.findUnique({ where: { key: templateName } });
    if (dbTpl && dbTpl.body) {
      return fillPlaceholders(dbTpl.body, vars);
    }
  } catch (_) {
    /* fall through to builtin */
  }

  const builtin = builtinTemplate(templateName, vars);
  if (builtin) return builtin;

  // unknown key: treat as raw message body
  let text = String(templateName || '');
  params.forEach((p, i) => {
    text = text.split(`{${i + 1}}`).join(String(p));
    text = text.split(`{${i}}`).join(String(p));
  });
  return fillPlaceholders(text, vars);
}

/* ---------- socket ---------- */
async function startSocket() {
  if (starting) return startPromise;
  starting = true;
  startPromise = (async () => {
    try {
      if (!fs.existsSync(SESSION_DIR)) fs.mkdirSync(SESSION_DIR, { recursive: true });
      const { state, saveCreds } = await useMultiFileAuthState(SESSION_DIR);
      const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: undefined }));

      status = 'connecting';
      qrDataUrl = null;

      sock = makeWASocket({
        version,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, pino({ level: 'silent' })),
        },
        printQRInTerminal: false,
        logger: pino({ level: 'silent' }),
        browser: [SALON_NAME.slice(0, 20) || 'Salon', 'Chrome', '1.0.0'],
        markOnlineOnConnect: false,
        syncFullHistory: false,
      });

      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          status = 'qr';
          try {
            qrDataUrl = await QRCode.toDataURL(qr);
          } catch (e) {
            console.error('QR generate failed', e);
          }
        }

        if (connection === 'open') {
          status = 'connected';
          qrDataUrl = null;
          console.log('WhatsApp connected');
          processQueue();
        }

        if (connection === 'close') {
          const code = lastDisconnect?.error?.output?.statusCode;
          const loggedOut = code === DisconnectReason.loggedOut;
          console.log('WhatsApp closed', { code, loggedOut });
          sock = null;
          starting = false;
          startPromise = null;
          if (loggedOut) {
            status = 'disconnected';
            qrDataUrl = null;
            try {
              fs.rmSync(SESSION_DIR, { recursive: true, force: true });
              fs.mkdirSync(SESSION_DIR, { recursive: true });
            } catch (_) {}
          } else {
            status = 'disconnected';
            setTimeout(() => {
              startSocket().catch(() => {});
            }, 3000);
          }
        }
      });
    } catch (err) {
      console.error('WhatsApp start error', err);
      status = 'disconnected';
      starting = false;
      startPromise = null;
      throw err;
    } finally {
      if (status !== 'connecting' && status !== 'qr') starting = false;
    }
  })();
  try {
    return await startPromise;
  } finally {
    if (status === 'connected' || status === 'qr' || status === 'disconnected') {
      starting = false;
    }
  }
}

async function ensureConnected() {
  if (sock && status === 'connected') return sock;
  if (!sock || status === 'disconnected') {
    await startSocket();
  }
  // wait briefly for open/qr
  for (let i = 0; i < 20 && status !== 'connected' && status !== 'qr'; i++) {
    await new Promise((r) => setTimeout(r, 250));
  }
  return sock;
}

/* ---------- queue sender ---------- */
function enqueue(jid, payload) {
  return new Promise((resolve) => {
    queue.push({ jid, payload, resolve });
    processQueue();
  });
}

async function processQueue() {
  if (queueRunning) return;
  queueRunning = true;
  while (queue.length) {
    const item = queue.shift();
    try {
      if (!sock || status !== 'connected') {
        await ensureConnected();
      }
      if (!sock || status !== 'connected') {
        item.resolve({ ok: false, error: 'WhatsApp not connected. Scan QR at /whatsapp' });
        continue;
      }
      if (item.payload.image) {
        await sock.sendMessage(item.jid, { image: item.payload.image, caption: item.payload.text || '' });
      } else {
        await sock.sendMessage(item.jid, { text: item.payload.text });
      }
      item.resolve({ ok: true });
      await new Promise((r) => setTimeout(r, SEND_DELAY_MS));
    } catch (err) {
      console.error('Send failed', err?.message || err);
      item.resolve({ ok: false, error: err?.message || 'Send failed' });
      await new Promise((r) => setTimeout(r, SEND_DELAY_MS));
    }
  }
  queueRunning = false;
}

/* ---------- public API ---------- */
async function logMessage({ userId, templateName, triggerType, status, messageType, providerMessageId, errorMessage }) {
  if (!userId) return;
  try {
    await prisma.messageLog.create({
      data: {
        userId,
        templateName: String(templateName).slice(0, 100),
        triggerType,
        status,
        messageType: messageType || 'TRANSACTIONAL',
        providerMessageId,
        errorMessage,
      },
    });
  } catch (logErr) {
    console.error('Failed to write MessageLog', logErr);
  }
}

/* Single outbound chokepoint.
   Order: type required → MESSAGING kill switch → THANK_YOU_AUTO dashboard
   switch → (MARKETING: marketing switch + central consent gate, fail closed)
   → connection → queue → MessageLog. */
async function deliver(toNumber, makePayload, opts = {}) {
  const { triggerType = 'MANUAL', userId = null, templateName = 'custom', messageType = null } = opts;

  // 1. unknown/missing type → BLOCK (never guess)
  if (!MESSAGE_TYPES.has(messageType)) {
    console.error(`Blocked outbound: missing/unknown messageType (trigger=${triggerType}, template=${String(templateName).slice(0, 40)})`);
    return { status: 'SKIPPED', providerMessageId: null, errorMessage: policy.REASON.UNKNOWN_MESSAGE_TYPE };
  }

  // 2. global kill switch (all message types)
  if (!isMessagingOn()) {
    return { status: 'SKIPPED', providerMessageId: null, errorMessage: 'Messaging is off (MESSAGING_STATUS=0)' };
  }

  // 2b. thank-you switch (AppSetting, dashboard-flipped, instant, no redeploy)
  if (triggerType === 'THANK_YOU_AUTO' && !(await policy.isThankYouDbOn())) {
    return { status: 'SKIPPED', providerMessageId: null, errorMessage: 'Thank-you messages are off (dashboard switch)' };
  }

  // 3. MARKETING → central policy gate (consent/suppression/frequency), FAIL CLOSED
  if (messageType === 'MARKETING') {
    if (!(await policy.isMarketingGloballyOn())) {
      return { status: 'SKIPPED', providerMessageId: null, errorMessage: 'Marketing is off (MARKETING_STATUS=0)' };
    }
    if (!userId) {
      return { status: 'SKIPPED', providerMessageId: null, errorMessage: policy.REASON.INVALID_RECIPIENT };
    }
    let user;
    try {
      user = await prisma.user.findUnique({ where: { id: userId } });
    } catch (e) {
      // consent lookup failed → DO NOT SEND
      console.error('policy user lookup failed (fail-closed)', e?.message || e);
      return { status: 'SKIPPED', providerMessageId: null, errorMessage: policy.REASON.POLICY_EVALUATION_FAILED };
    }
    const verdict = await policy.evaluateMarketingForUser(user, null);
    if (!verdict.allowed) {
      if (policy.isPermanentReason(verdict.reason)) {
        await logMessage({ userId, templateName, triggerType, status: 'SKIPPED', messageType: 'MARKETING', errorMessage: verdict.reason });
        policy.audit('MARKETING_SEND_BLOCKED', { userId, reason: verdict.reason, template: String(templateName).slice(0, 60) });
      }
      return { status: 'SKIPPED', providerMessageId: null, errorMessage: verdict.reason };
    }
  }

  let statusOut = 'FAILED';
  let providerMessageId = null;
  let errorMessage = null;

  try {
    const jid = toJid(toNumber);
    if (!jid) throw new Error('Invalid WhatsApp number');

    if (!sock || status !== 'connected') {
      await ensureConnected();
    }
    if (status !== 'connected') {
      throw new Error(status === 'qr' ? 'Waiting for QR scan. Open /whatsapp to pair.' : 'WhatsApp not connected. Open /whatsapp to pair.');
    }

    const result = await enqueue(jid, makePayload());
    if (!result.ok) throw new Error(result.error);
    statusOut = 'SENT';
    providerMessageId = `local_${Date.now()}`;
  } catch (err) {
    statusOut = 'FAILED';
    errorMessage = err.message || 'Unknown error';
  }

  // marketing SENT → record for per-customer frequency control
  if (messageType === 'MARKETING' && statusOut === 'SENT' && userId) {
    try {
      await prisma.user.update({ where: { id: userId }, data: { lastMarketingSentAt: new Date() } });
    } catch (_) {
      /* frequency anchor update is best-effort; gate still fail-closes next time */
    }
    policy.audit('MARKETING_SEND_ALLOWED', { userId, template: String(templateName).slice(0, 60) });
  }

  await logMessage({ userId, templateName, triggerType, status: statusOut, messageType, providerMessageId, errorMessage });

  return { status: statusOut, providerMessageId, errorMessage };
}

async function sendMessage(toNumber, text, opts = {}) {
  return deliver(toNumber, () => ({ text }), opts);
}

async function sendImageMessage(toNumber, imageBuffer, caption, opts = {}) {
  return deliver(toNumber, () => ({ image: imageBuffer, text: caption || '' }), opts);
}

async function sendTemplateMessage(toNumber, templateName, params = [], opts = {}) {
  const text = await renderTemplate(templateName, params);
  const messageType = opts.messageType || (await resolveTemplateType(templateName));
  return deliver(toNumber, () => ({ text }), {
    ...opts,
    templateName: opts.templateName || templateName,
    messageType,
  });
}

async function sendBirthdayWish(user) {
  // birthday builtin contains an offer → resolved MARKETING → requires consent
  return sendTemplateMessage(user.wpNo, 'birthday_wish', [user.name], { triggerType: 'BIRTHDAY_AUTO', userId: user.id });
}

async function sendReengagement(user) {
  return sendTemplateMessage(user.wpNo, 'reengagement_nudge', [user.name], { triggerType: 'REENGAGEMENT_AUTO', userId: user.id });
}

async function sendThankYou(user, serviceName, visitCount = 1) {
  const tpl = visitCount > 0 && visitCount % 3 === 0 ? 'thank_you_review' : 'thank_you';
  return sendTemplateMessage(user.wpNo, tpl, [user.name, serviceName || 'service'], { triggerType: 'THANK_YOU_AUTO', userId: user.id });
}

/* test-only: inject a fake connected socket so gate logic runs without Baileys */
function __testInject(sockObj, state) {
  sock = sockObj;
  status = state;
}

function getStatus() {
  return { status, hasQR: !!qrDataUrl };
}

function getQR() {
  return qrDataUrl;
}

async function connect() {
  await ensureConnected();
  return getStatus();
}

async function disconnect() {
  try {
    if (sock) await sock.logout();
  } catch (_) {}
  sock = null;
  status = 'disconnected';
  qrDataUrl = null;
  starting = false;
  startPromise = null;
  try {
    fs.rmSync(SESSION_DIR, { recursive: true, force: true });
    fs.mkdirSync(SESSION_DIR, { recursive: true });
  } catch (_) {}
  return getStatus();
}

module.exports = {
  sendMessage,
  sendImageMessage,
  sendTemplateMessage,
  sendBirthdayWish,
  sendReengagement,
  sendThankYou,
  renderTemplate,
  resolveTemplateType,
  MESSAGE_TYPES,
  getStatus,
  getQR,
  connect,
  disconnect,
  fmtOfferDate,
  SALON_NAME,
  OFFER_DETAILS,
  BOOKING_NOTE,
  __testInject,
};
