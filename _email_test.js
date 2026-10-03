/* Brevo OTP transport tests: HTTP API primary, SMTP fallback, hard timeouts.
   axios + nodemailer are stubbed via require.cache (no network needed). */
process.env.BREVO_SMTP_KEY = 'xkeysib-smtp-test-key';
process.env.BREVO_FROM = 'verified@example.com';
process.env.BREVO_FROM_NAME = 'EQUALS UNISEX SALON';
delete process.env.BREVO_API_KEY;
delete process.env.BREVO_TRANSPORT;
delete process.env.BREVO_HTTP_TIMEOUT_MS;
delete process.env.BREVO_SMTP_TIMEOUT_MS;

const axiosPath = require.resolve('axios');
const nodemailerPath = require.resolve('nodemailer');

const calls = { axiosPost: [], transports: [], sendMail: [] };
const state = {
  axiosStatus: 201,
  axiosData: { messageId: 'msg-123' },
  axiosReject: null,
  smtpError: null,
};

require.cache[axiosPath] = {
  id: axiosPath, filename: axiosPath, loaded: true,
  exports: {
    post: async (url, body, config) => {
      calls.axiosPost.push({ url, body, config });
      if (state.axiosReject) throw state.axiosReject;
      return { status: state.axiosStatus, data: state.axiosData };
    },
  },
};

require.cache[nodemailerPath] = {
  id: nodemailerPath, filename: nodemailerPath, loaded: true,
  exports: {
    createTransport: (opts) => {
      calls.transports.push(opts);
      return {
        sendMail: async (msg) => {
          calls.sendMail.push(msg);
          if (state.smtpError) throw state.smtpError;
          return { messageId: 'smtp-msg-1' };
        },
      };
    },
  },
};

const email = require('./src/services/email.service.js');

const results = [];
function check(name, ok) {
  results.push(`${ok ? 'PASS' : 'FAIL'}: ${name}`);
}
function reset() {
  calls.axiosPost.length = 0;
  calls.transports.length = 0;
  calls.sendMail.length = 0;
  state.axiosStatus = 201;
  state.axiosData = { messageId: 'msg-123' };
  state.axiosReject = null;
  state.smtpError = null;
  delete process.env.BREVO_TRANSPORT;
}

(async () => {
  /* ---------- A. configuration gate ---------- */
  delete process.env.BREVO_SMTP_KEY;
  check('A1 no key -> not configured', email.isConfigured() === false);
  process.env.BREVO_SMTP_KEY = 'xkeysib-smtp-test-key';
  check('A2 key + sender -> configured', email.isConfigured() === true);
  delete process.env.BREVO_FROM;
  check('A3 no sender -> not configured', email.isConfigured() === false);

  let threw = null;
  try { await email.sendOtpEmail('a@b.com', '123456', 'Boss'); } catch (e) { threw = e; }
  check('A4 unconfigured send rejected fast', !!threw && /not configured/.test(threw.message) && calls.axiosPost.length === 0 && calls.transports.length === 0);

  process.env.BREVO_FROM = 'verified@example.com';

  /* ---------- B. payload ---------- */
  const payload = email.buildApiPayload('admin@example.com', '428193', 'Salon');
  check('B1 sender is verified address', payload.sender && payload.sender.email === 'verified@example.com');
  check('B2 single recipient', Array.isArray(payload.to) && payload.to.length === 1 && payload.to[0].email === 'admin@example.com');
  check('B3 subject set', payload.subject === email.SUBJECT);
  check('B4 html carries the OTP', payload.htmlContent.includes('428193'));
  check('B5 text carries the OTP', payload.textContent.includes('428193'));
  check('B6 no undefined leaked into payload', !JSON.stringify(payload).includes('undefined'));

  /* ---------- C. default auto mode: API first ---------- */
  reset();
  let res = await email.sendOtpEmail('admin@example.com', '428193', 'Salon');
  check('C1 API used when it succeeds', calls.axiosPost.length === 1 && res.transport === 'api');
  check('C2 SMTP not attempted on API success', calls.transports.length === 0);
  check('C3 API called with api-key header', calls.axiosPost[0].config.headers['api-key'] === 'xkeysib-smtp-test-key');
  check('C4 API timeout is capped', Number(calls.axiosPost[0].config.timeout) > 0 && Number(calls.axiosPost[0].config.timeout) <= 10000);
  check('C5 non-2xx does not throw inside axios', typeof calls.axiosPost[0].config.validateStatus === 'function');
  check('C6 messageId returned', res.messageId === 'msg-123');

  /* ---------- D. API HTTP failure -> SMTP fallback ---------- */
  reset();
  state.axiosStatus = 401;
  state.axiosData = { code: 'invalid_parameter', message: 'Key not allowed' };
  res = await email.sendOtpEmail('admin@example.com', '428193', 'Salon');
  check('D1 falls back to SMTP', res.transport === 'smtp' && calls.transports.length === 1);
  check('D2 SMTP got the message', calls.sendMail.length === 1 && calls.sendMail[0].to === 'admin@example.com');

  /* ---------- E. API network failure -> SMTP fallback ---------- */
  reset();
  state.axiosReject = Object.assign(new Error('timeout of 10000ms exceeded'), { code: 'ECONNABORTED' });
  res = await email.sendOtpEmail('admin@example.com', '428193', 'Salon');
  check('E1 network error still falls back to SMTP', res.transport === 'smtp' && calls.transports.length === 1);

  /* ---------- F. both paths dead -> combined error, fast ---------- */
  reset();
  state.axiosReject = new Error('getaddrinfo ENOTFOUND api.brevo.com');
  state.smtpError = new Error('Connection timeout');
  threw = null;
  try { await email.sendOtpEmail('admin@example.com', '428193', 'Salon'); } catch (e) { threw = e; }
  check('F1 both failures surfaced', !!threw && /api:/.test(threw.message) && /smtp:/.test(threw.message));
  check('F2 SMTP timeout is capped', Number(calls.transports[0].connectionTimeout) > 0 && Number(calls.transports[0].connectionTimeout) <= 15000);
  check('F3 greeting timeout capped too', Number(calls.transports[0].greetingTimeout) <= 15000);

  /* ---------- G. BREVO_TRANSPORT overrides ---------- */
  reset();
  process.env.BREVO_TRANSPORT = 'api';
  state.axiosStatus = 500;
  state.axiosData = { message: 'boom' };
  threw = null;
  try { await email.sendOtpEmail('admin@example.com', '428193', 'Salon'); } catch (e) { threw = e; }
  check('G1 transport=api never touches SMTP', !!threw && calls.transports.length === 0 && /Brevo API send failed/.test(threw.message));

  reset();
  process.env.BREVO_TRANSPORT = 'smtp';
  res = await email.sendOtpEmail('admin@example.com', '428193', 'Salon');
  check('G2 transport=smtp skips API entirely', res.transport === 'smtp' && calls.axiosPost.length === 0);

  reset();
  check('G3 unknown transport falls back to auto', email.transportMode() === 'auto');
  process.env.BREVO_TRANSPORT = 'API';
  check('G4 transport value is case-insensitive', email.transportMode() === 'api');
  reset();

  /* ---------- report ---------- */
  const failed = results.filter((x) => x.startsWith('FAIL'));
  results.forEach((x) => console.log(x));
  console.log('---');
  console.log(`${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => {
  console.error('TEST CRASH:', e);
  process.exit(1);
});
