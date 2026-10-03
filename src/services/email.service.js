const nodemailer = require('nodemailer');
const { resetPasswordTemplate } = require('../templates/reset-password');

/* Template lives in src/templates/reset-password.js — edit that file to
   change how the OTP mail looks. Contact/social values come from env. */
const SUBJECT = 'Reset your password - EQUALS UNISEX SALON';

const OTP_TTL_MINUTES = 10;

function isConfigured() {
  return !!(process.env.BREVO_SMTP_KEY && (process.env.BREVO_FROM || process.env.BREVO_ADMIN_EMAIL));
}

async function sendOtpEmail(to, code, firstName) {
  if (!isConfigured()) {
    throw new Error('Brevo SMTP is not configured — set BREVO_SMTP_KEY and BREVO_FROM');
  }

  const from = process.env.BREVO_FROM || process.env.BREVO_ADMIN_EMAIL;
  const user = process.env.BREVO_SMTP_USER || from;
  const host = process.env.BREVO_SMTP_HOST || 'smtp-relay.brevo.com';
  const port = Number(process.env.BREVO_SMTP_PORT || 587);

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: { user, pass: process.env.BREVO_SMTP_KEY },
  });

  const info = await transporter.sendMail({
    from: `"EQUALS UNISEX SALON" <${from}>`,
    to,
    subject: SUBJECT,
    html: resetPasswordTemplate(firstName, code),
    text: `Hi ${firstName || 'Admin'},\n\nYour one-time password is ${code}. It expires in ${OTP_TTL_MINUTES} minutes and can be used once.\n\nIf you did not request this, ignore this email — your password will stay the same.`,
  });

  return { messageId: info.messageId };
}

module.exports = { sendOtpEmail, isConfigured, OTP_TTL_MINUTES, SUBJECT };
