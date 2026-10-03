const axios = require('axios');
const nodemailer = require('nodemailer');
const dns = require('dns');
const { resetPasswordTemplate } = require('../templates/reset-password');

/* Brevo delivery.
   Default is the HTTP API (port 443) with an SMTP fallback. Outbound SMTP on
   587 stalls on some hosts; nodemailer then sits on its default 2-minute
   connectionTimeout and the proxy returns 502 before we can answer. HTTPS
   cannot stall like that, and both paths are capped so a failure reports in
   seconds instead of minutes.
   BREVO_TRANSPORT=api  -> HTTP API only (no SMTP attempt)
   BREVO_TRANSPORT=smtp -> legacy SMTP only
   BREVO_TRANSPORT=auto -> HTTP API first, SMTP on failure (default) */
if (typeof dns.setDefaultResultOrder === 'function') {
  // broken IPv6 routes make connects hang until timeout; prefer A records
  dns.setDefaultResultOrder('ipv4first');
}

const SUBJECT = 'Reset your password - EQUALS UNISEX SALON';
const OTP_TTL_MINUTES = 10;

const API_URL = 'https://api.brevo.com/v3/smtp/email';
const HTTP_TIMEOUT_MS = Number(process.env.BREVO_HTTP_TIMEOUT_MS || 10000);
const SMTP_TIMEOUT_MS = Number(process.env.BREVO_SMTP_TIMEOUT_MS || 15000);

function apiKey() {
  return process.env.BREVO_API_KEY || process.env.BREVO_SMTP_KEY || null;
}

function senderEmail() {
  return process.env.BREVO_FROM || process.env.BREVO_ADMIN_EMAIL || null;
}

function isConfigured() {
  return !!(apiKey() && senderEmail());
}

function transportMode() {
  const raw = String(process.env.BREVO_TRANSPORT || 'auto').toLowerCase();
  return raw === 'api' || raw === 'smtp' ? raw : 'auto';
}

function messageBody(to, code, firstName) {
  return {
    html: resetPasswordTemplate(firstName, code),
    text:
      `Hi ${firstName || 'Admin'},\n\nYour one-time password is ${code}. ` +
      `It expires in ${OTP_TTL_MINUTES} minutes and can be used once.\n\n` +
      `If you did not request this, ignore this email — your password will stay the same.`,
  };
}

function buildApiPayload(to, code, firstName) {
  const { html, text } = messageBody(to, code, firstName);
  return {
    sender: { name: process.env.BREVO_FROM_NAME || 'EQUALS UNISEX SALON', email: senderEmail() },
    to: [{ email: to }],
    subject: SUBJECT,
    htmlContent: html,
    textContent: text,
  };
}

async function sendViaApi(to, code, firstName) {
  const key = apiKey();
  if (!key) throw new Error('no Brevo API/SMTP key configured');

  const res = await axios.post(API_URL, buildApiPayload(to, code, firstName), {
    headers: { 'api-key': key, 'content-type': 'application/json', accept: 'application/json' },
    timeout: HTTP_TIMEOUT_MS,
    validateStatus: () => true,
  });

  if (res.status < 200 || res.status >= 300) {
    const detail = JSON.stringify(res.data || {}).slice(0, 300);
    throw new Error(`Brevo API responded ${res.status} ${detail}`);
  }
  return { messageId: (res.data && (res.data.messageId || res.data.reference)) || null, transport: 'api' };
}

async function sendViaSmtp(to, code, firstName) {
  const key = apiKey();
  if (!key) throw new Error('no Brevo SMTP key configured');

  const from = senderEmail();
  const user = process.env.BREVO_SMTP_USER || from;
  const host = process.env.BREVO_SMTP_HOST || 'smtp-relay.brevo.com';
  const port = Number(process.env.BREVO_SMTP_PORT || 587);

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass: key },
    connectionTimeout: SMTP_TIMEOUT_MS,
    greetingTimeout: SMTP_TIMEOUT_MS,
    socketTimeout: SMTP_TIMEOUT_MS * 2,
  });

  const { html, text } = messageBody(to, code, firstName);
  const info = await transporter.sendMail({
    from: `"EQUALS UNISEX SALON" <${from}>`,
    to,
    subject: SUBJECT,
    html,
    text,
  });

  return { messageId: info && info.messageId, transport: 'smtp' };
}

async function sendOtpEmail(to, code, firstName) {
  if (!isConfigured()) {
    throw new Error('Brevo is not configured — set BREVO_API_KEY (or BREVO_SMTP_KEY) and BREVO_FROM');
  }

  const mode = transportMode();
  const failures = [];

  if (mode !== 'smtp') {
    try {
      return await sendViaApi(to, code, firstName);
    } catch (err) {
      failures.push(`api: ${err.message}`);
      if (mode === 'api') throw new Error(`Brevo API send failed — ${err.message}`);
    }
  }

  if (mode !== 'api') {
    try {
      return await sendViaSmtp(to, code, firstName);
    } catch (err) {
      failures.push(`smtp: ${err.message}`);
    }
  }

  throw new Error(`Could not send OTP email (${failures.join(' | ')})`);
}

module.exports = {
  sendOtpEmail,
  isConfigured,
  sendViaApi,
  sendViaSmtp,
  buildApiPayload,
  transportMode,
  OTP_TTL_MINUTES,
  SUBJECT,
};
