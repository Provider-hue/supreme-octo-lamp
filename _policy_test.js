/* P1 consent/policy/classification/kill-switch tests.
   Prisma is stubbed via require.cache (no DB needed); socket is injected. */
process.env.WA_SEND_DELAY_MS = '0';
process.env.MARKETING_STATUS = '1';
process.env.MESSAGING_STATUS = '1';

const path = require('path');
const prismaPath = path.resolve(__dirname, 'src', 'lib', 'prisma.js');

const calls = { logCreates: [], userUpdates: [], upserts: [] };
const state = {
  appSettingRow: null,      // null = no row (default on) — key: marketingStatus
  adminAuthRow: null,       // key: adminAuth (null = env credentials fallback)
  appSettingThrows: false,
  userRow: null,
  userThrows: false,
  logFindMany: [],          // rows returned by messageLog.findMany
  logFindManyThrows: false,
  tplRows: {},
};

const prismaStub = {
  appSetting: {
    findUnique: async (args) => {
      if (state.appSettingThrows) throw new Error('db down');
      if (args && args.where && args.where.key === 'adminAuth') return state.adminAuthRow;
      return state.appSettingRow;
    },
    upsert: async (args) => { calls.upserts.push(args); return args; },
  },
  messageLog: {
    findMany: async () => {
      if (state.logFindManyThrows) throw new Error('db down');
      return state.logFindMany;
    },
    create: async (args) => { calls.logCreates.push(args.data); return args.data; },
    count: async () => 0,
  },
  user: {
    findUnique: async () => {
      if (state.userThrows) throw new Error('db down');
      return state.userRow;
    },
    update: async (args) => { calls.userUpdates.push(args); return args.data; },
    create: async (args) => { calls.userCreate = args.data; return { id: 'u9', ...args.data }; },
  },
  messageTemplate: {
    findUnique: async (args) => state.tplRows[args.where.key] || null,
  },
};

require.cache[prismaPath] = {
  id: prismaPath, filename: prismaPath, loaded: true,
  exports: { prisma: prismaStub },
};

const policy = require('./src/services/policy.service.js');
const wa = require('./src/services/whatsapp.service.js');

const results = [];
function check(name, ok) { results.push((ok ? 'PASS' : 'FAIL') + ': ' + name); }
function eq(a, b) { return a === b; }

function mkUser(over = {}) {
  return {
    id: 'u1', name: 'Asha', wpNo: '9876543210',
    marketingOptIn: true, marketingOptOutAt: null, marketingSuppressed: false,
    lastMarketingSentAt: null, ...over,
  };
}
const OK30 = { user: mkUser(), campaign: null, marketing30d: 0 };

/* ---------- A. gate core ---------- */
check('consent+count0 allowed', policy.evaluateMarketing(OK30).allowed === true);
check('no consent -> NO_MARKETING_CONSENT', policy.evaluateMarketing({ user: mkUser({ marketingOptIn: false }), campaign: null, marketing30d: 0 }).reason === policy.REASON.NO_MARKETING_CONSENT);
check('opted out -> MARKETING_OPTED_OUT (beats optIn)', policy.evaluateMarketing({ user: mkUser({ marketingOptOutAt: new Date() }), campaign: null, marketing30d: 0 }).reason === policy.REASON.MARKETING_OPTED_OUT);
check('suppressed -> CUSTOMER_SUPPRESSED', policy.evaluateMarketing({ user: mkUser({ marketingSuppressed: true }), campaign: null, marketing30d: 0 }).reason === policy.REASON.CUSTOMER_SUPPRESSED);
check('bad phone -> INVALID_RECIPIENT', policy.evaluateMarketing({ user: mkUser({ wpNo: '12345' }), campaign: null, marketing30d: 0 }).reason === policy.REASON.INVALID_RECIPIENT);
check('null user -> INVALID_RECIPIENT', policy.evaluateMarketing({ user: null, campaign: null, marketing30d: 0 }).reason === policy.REASON.INVALID_RECIPIENT);
check('count null -> POLICY_EVALUATION_FAILED', policy.evaluateMarketing({ user: mkUser(), campaign: null, marketing30d: null }).reason === policy.REASON.POLICY_EVALUATION_FAILED);
check('count undefined -> POLICY_EVALUATION_FAILED', policy.evaluateMarketing({ user: mkUser(), campaign: null, marketing30d: undefined }).reason === policy.REASON.POLICY_EVALUATION_FAILED);
check('count -1 (db sentinel) -> POLICY_EVALUATION_FAILED', policy.evaluateMarketing({ user: mkUser(), campaign: null, marketing30d: -1 }).reason === policy.REASON.POLICY_EVALUATION_FAILED);
check('count 4 -> FREQUENCY_LIMIT', policy.evaluateMarketing({ user: mkUser(), campaign: null, marketing30d: 4 }).reason === policy.REASON.FREQUENCY_LIMIT);
check('count 3 allowed', policy.evaluateMarketing({ user: mkUser(), campaign: null, marketing30d: 3 }).allowed === true);
check('sent 1d ago -> FREQUENCY_LIMIT (7d interval)', policy.evaluateMarketing({ user: mkUser({ lastMarketingSentAt: new Date(Date.now() - 24 * 3600 * 1000) }), campaign: null, marketing30d: 1 }).reason === policy.REASON.FREQUENCY_LIMIT);
check('sent 8d ago allowed', policy.evaluateMarketing({ user: mkUser({ lastMarketingSentAt: new Date(Date.now() - 8 * 24 * 3600 * 1000) }), campaign: null, marketing30d: 1 }).allowed === true);
check('campaign PAUSED -> CAMPAIGN_DISABLED', policy.evaluateMarketing({ ...OK30, campaign: { status: 'PAUSED' } }).reason === policy.REASON.CAMPAIGN_DISABLED);
check('campaign RUNNING allowed', policy.evaluateMarketing({ ...OK30, campaign: { status: 'RUNNING' } }).allowed === true);
check('campaign null allowed', policy.evaluateMarketing({ ...OK30, campaign: null }).allowed === true);

check('permanent: NO_MARKETING_CONSENT', policy.isPermanentReason(policy.REASON.NO_MARKETING_CONSENT) === true);
check('permanent: FREQUENCY_LIMIT', policy.isPermanentReason(policy.REASON.FREQUENCY_LIMIT) === true);
check('permanent: CUSTOMER_SUPPRESSED', policy.isPermanentReason(policy.REASON.CUSTOMER_SUPPRESSED) === true);
check('transient: POLICY_EVALUATION_FAILED', policy.isPermanentReason(policy.REASON.POLICY_EVALUATION_FAILED) === false);
check('transient: CAMPAIGN_DISABLED', policy.isPermanentReason(policy.REASON.CAMPAIGN_DISABLED) === false);

/* ---------- B. phone sanity ---------- */
check('10-digit -> valid', policy.isValidPhone('9876543210') === true);
check('+91 spaced -> valid', policy.isValidPhone('+91 98765 43210') === true);
check('0-prefixed -> valid', policy.isValidPhone('09876543210') === true);
check('short -> invalid', policy.isValidPhone('12345') === false);
check('empty -> invalid', policy.isValidPhone('') === false);
check('letters -> invalid', policy.isValidPhone('abcdefghij') === false);

/* ---------- C. kill switches ---------- */
(async () => {
  process.env.MARKETING_STATUS = '1';
  check('env on by default', policy.isMarketingEnvOn() === true);
  process.env.MARKETING_STATUS = '0';
  check('env MARKETING_STATUS=0 -> off', policy.isMarketingEnvOn() === false);
  check('env off forces global off (AND)', (await policy.isMarketingGloballyOn()) === false);
  process.env.MARKETING_STATUS = '1';

  policy.invalidateToggleCache();
  state.appSettingRow = null;
  check('db row missing -> on (default)', (await policy.isMarketingDbOn()) === true);

  policy.invalidateToggleCache();
  state.appSettingRow = { key: 'marketingStatus', value: 'off' };
  check('db toggle off -> off', (await policy.isMarketingDbOn()) === false);

  policy.invalidateToggleCache();
  state.appSettingThrows = true;
  check('db error -> fail closed (off)', (await policy.isMarketingDbOn()) === false);
  state.appSettingThrows = false;

  state.appSettingRow = { key: 'marketingStatus', value: 'off' };
  policy.invalidateToggleCache();
  await policy.setMarketingGlobally(true);
  check('setMarketingGlobally(true) upserts', calls.upserts.length === 1 && calls.upserts[0].update.value === 'on');
  state.appSettingRow = { key: 'marketingStatus', value: 'on' };
  check('after enable -> on', (await policy.isMarketingDbOn()) === true);
  await policy.setMarketingGlobally(false);
  state.appSettingRow = { key: 'marketingStatus', value: 'off' };
  check('after disable -> off', (await policy.isMarketingDbOn()) === false);

  /* ---------- D. 30d counts ---------- */
  state.logFindManyThrows = false;
  state.logFindMany = [{ userId: 'u1' }, { userId: 'u1' }];
  const m1 = await policy.getMarketingCounts30d(['u1', 'u2']);
  check('counts aggregate', m1.u1 === 2 && m1.u2 === undefined);
  state.logFindManyThrows = true;
  const m2 = await policy.getMarketingCounts30d(['u1']);
  check('counts db error -> -1 sentinel', m2.u1 === -1);
  state.logFindManyThrows = false;
  const m3 = await policy.getMarketingCounts30d([]);
  check('counts empty input -> {}', Object.keys(m3).length === 0);

  state.logFindMany = [];
  const v = await policy.evaluateMarketingForUser(mkUser(), null);
  check('evaluateMarketingForUser allowed (count 0)', v.allowed === true);

  /* ---------- E. classification ---------- */
  check('birthday_wish -> MARKETING', (await wa.resolveTemplateType('birthday_wish')) === 'MARKETING');
  check('reengagement_nudge -> MARKETING', (await wa.resolveTemplateType('reengagement_nudge')) === 'MARKETING');
  check('default_offer -> MARKETING', (await wa.resolveTemplateType('default_offer')) === 'MARKETING');
  check('thank_you -> TRANSACTIONAL', (await wa.resolveTemplateType('thank_you')) === 'TRANSACTIONAL');
  check('thank_you_review -> TRANSACTIONAL', (await wa.resolveTemplateType('thank_you_review')) === 'TRANSACTIONAL');
  state.tplRows.my_tpl = { templateType: 'MARKETING' };
  check('db user template MARKETING', (await wa.resolveTemplateType('my_tpl')) === 'MARKETING');
  state.tplRows.my_tpl2 = { templateType: 'TRANSACTIONAL' };
  check('db user template TRANSACTIONAL', (await wa.resolveTemplateType('my_tpl2')) === 'TRANSACTIONAL');
  check('unknown user template -> null (caller must declare)', (await wa.resolveTemplateType('missing_tpl')) === null);
  check('MESSAGE_TYPES complete', wa.MESSAGE_TYPES.has('MARKETING') && wa.MESSAGE_TYPES.has('TRANSACTIONAL') && wa.MESSAGE_TYPES.has('CUSTOMER_INITIATED') && wa.MESSAGE_TYPES.size === 3);

  /* ---------- F. deliver() gate (injected socket) ---------- */
  let sockCalls = 0;
  const fakeSock = { sendMessage: async (jid, payload) => { sockCalls += 1; return { key: { id: 'x' } }; } };
  wa.__testInject(fakeSock, 'connected');

  // reset per-test counters
  const nLogs = () => calls.logCreates.length;
  const nSock = () => sockCalls;
  function resetDeliver() { calls.logCreates.length = 0; calls.userUpdates.length = 0; sockCalls = 0; }

  // F1: marketing + consent OK -> SENT
  process.env.MARKETING_STATUS = '1'; process.env.MESSAGING_STATUS = '1';
  policy.invalidateToggleCache();
  state.appSettingRow = { key: 'marketingStatus', value: 'on' };
  state.userRow = mkUser(); state.userThrows = false; state.logFindMany = [];
  resetDeliver();
  let r = await wa.sendMessage('9876543210', 'hi offer', { triggerType: 'MANUAL', userId: 'u1', templateName: 'bc_x', messageType: 'MARKETING' });
  check('F1 marketing consent -> SENT', r.status === 'SENT' && nSock() === 1);
  check('F1 MessageLog SENT/marketing', nLogs() === 1 && calls.logCreates[0].status === 'SENT' && calls.logCreates[0].messageType === 'MARKETING');
  check('F1 lastMarketingSentAt updated', calls.userUpdates.length === 1 && calls.userUpdates[0].data.lastMarketingSentAt instanceof Date);

  // F2: marketing without consent -> SKIPPED + permanent log, socket untouched
  state.userRow = mkUser({ marketingOptIn: false });
  resetDeliver();
  r = await wa.sendMessage('9876543210', 'hi offer', { triggerType: 'MANUAL', userId: 'u1', templateName: 'bc_x', messageType: 'MARKETING' });
  check('F2 no consent -> SKIPPED', r.status === 'SKIPPED' && r.errorMessage === policy.REASON.NO_MARKETING_CONSENT);
  check('F2 nothing sent', nSock() === 0);
  check('F2 SKIPPED logged with reason', nLogs() === 1 && calls.logCreates[0].status === 'SKIPPED' && calls.logCreates[0].errorMessage === policy.REASON.NO_MARKETING_CONSENT);

  // F3: marketing but opted out -> SKIPPED
  state.userRow = mkUser({ marketingOptOutAt: new Date() });
  resetDeliver();
  r = await wa.sendMessage('9876543210', 'x', { userId: 'u1', templateName: 'bc_x', messageType: 'MARKETING' });
  check('F3 opted out -> SKIPPED', r.status === 'SKIPPED' && r.errorMessage === policy.REASON.MARKETING_OPTED_OUT && nSock() === 0);

  // F4: marketing + frequency exhausted -> SKIPPED permanent
  state.userRow = mkUser();
  state.logFindMany = new Array(4).fill({ userId: 'u1' });
  resetDeliver();
  r = await wa.sendMessage('9876543210', 'x', { userId: 'u1', templateName: 'bc_x', messageType: 'MARKETING' });
  check('F4 4-in-30d -> FREQUENCY_LIMIT', r.status === 'SKIPPED' && r.errorMessage === policy.REASON.FREQUENCY_LIMIT && nSock() === 0);
  state.logFindMany = [];

  // F5: marketing kill switch (env) -> blocked before user load
  process.env.MARKETING_STATUS = '0';
  resetDeliver();
  r = await wa.sendMessage('9876543210', 'x', { userId: 'u1', templateName: 'bc_x', messageType: 'MARKETING' });
  check('F5 env marketing off -> SKIPPED', r.status === 'SKIPPED' && /Marketing is off/.test(r.errorMessage) && nSock() === 0 && nLogs() === 0);
  process.env.MARKETING_STATUS = '1';

  // F6: db toggle off -> blocked
  policy.invalidateToggleCache();
  state.appSettingRow = { key: 'marketingStatus', value: 'off' };
  resetDeliver();
  r = await wa.sendMessage('9876543210', 'x', { userId: 'u1', templateName: 'bc_x', messageType: 'MARKETING' });
  check('F6 db marketing off -> SKIPPED', r.status === 'SKIPPED' && /Marketing is off/.test(r.errorMessage) && nSock() === 0);
  state.appSettingRow = { key: 'marketingStatus', value: 'on' };
  policy.invalidateToggleCache();

  // F7: marketing user lookup failure -> fail closed, no log (transient)
  state.userThrows = true;
  resetDeliver();
  r = await wa.sendMessage('9876543210', 'x', { userId: 'u1', templateName: 'bc_x', messageType: 'MARKETING' });
  check('F7 db user lookup fails -> POLICY_EVALUATION_FAILED', r.status === 'SKIPPED' && r.errorMessage === policy.REASON.POLICY_EVALUATION_FAILED);
  check('F7 no MessageLog (transient)', nLogs() === 0 && nSock() === 0);
  state.userThrows = false;

  // F8: marketing with missing userId -> INVALID_RECIPIENT
  resetDeliver();
  r = await wa.sendMessage('9876543210', 'x', { templateName: 'bc_x', messageType: 'MARKETING' });
  check('F8 marketing without userId -> SKIPPED', r.status === 'SKIPPED' && r.errorMessage === policy.REASON.INVALID_RECIPIENT && nLogs() === 0);

  // F9: TRANSACTIONAL is NOT consent-gated (no-consent user still sends)
  state.userRow = mkUser({ marketingOptIn: false, marketingSuppressed: true });
  resetDeliver();
  r = await wa.sendMessage('9876543210', 'Your appointment is confirmed', { triggerType: 'MANUAL', userId: 'u1', templateName: 'custom', messageType: 'TRANSACTIONAL' });
  check('F9 transactional ignores consent -> SENT', r.status === 'SENT' && nSock() === 1);
  check('F9 log is TRANSACTIONAL', nLogs() === 1 && calls.logCreates[0].messageType === 'TRANSACTIONAL' && calls.logCreates[0].status === 'SENT');
  check('F9 no lastMarketingSentAt update', calls.userUpdates.length === 0);

  // F10: CUSTOMER_INITIATED also passes
  resetDeliver();
  r = await wa.sendMessage('9876543210', 'ok maam', { userId: 'u1', templateName: 'custom', messageType: 'CUSTOMER_INITIATED' });
  check('F10 customer-initiated -> SENT', r.status === 'SENT');

  // F11: missing type -> BLOCK, never guessed
  resetDeliver();
  r = await wa.sendMessage('9876543210', 'x', { userId: 'u1', templateName: 'custom' });
  check('F11 missing type -> UNKNOWN_MESSAGE_TYPE', r.status === 'SKIPPED' && r.errorMessage === policy.REASON.UNKNOWN_MESSAGE_TYPE && nSock() === 0);

  // F12: MESSAGING_STATUS=0 blocks everything
  process.env.MESSAGING_STATUS = '0';
  resetDeliver();
  r = await wa.sendMessage('9876543210', 'x', { userId: 'u1', templateName: 'custom', messageType: 'TRANSACTIONAL' });
  check('F12 messaging off blocks transactional', r.status === 'SKIPPED' && /Messaging is off/.test(r.errorMessage) && nSock() === 0);
  process.env.MESSAGING_STATUS = '1';

  /* ---------- I. thank-you switch (dashboard, AppSetting) ---------- */
  state.appSettingRow = null;
  check('I1 thank-you default ON (no row)', (await policy.isThankYouDbOn()) === true);
  state.appSettingRow = { key: 'thankYouStatus', value: 'off' };
  check('I2 thankyouStatus=off -> OFF', (await policy.isThankYouDbOn()) === false);
  state.appSettingRow = { key: 'thankYouStatus', value: 'on' };
  check('I3 thankyouStatus=on -> ON', (await policy.isThankYouDbOn()) === true);
  state.appSettingThrows = true;
  check('I4 db error -> fail-closed OFF', (await policy.isThankYouDbOn()) === false);
  state.appSettingThrows = false;
  await policy.setThankYouGlobally(false);
  const tyUpsert = calls.upserts.filter((u) => u.where && u.where.key === 'thankYouStatus').pop();
  check('I5 setThankYouGlobally(false) upserts off', !!tyUpsert && ((tyUpsert.update && tyUpsert.update.value === 'off') || (tyUpsert.create && tyUpsert.create.value === 'off')));
  await policy.setThankYouGlobally(true);
  const tyUpsert2 = calls.upserts.filter((u) => u.where && u.where.key === 'thankYouStatus').pop();
  check('I5 setThankYouGlobally(true) upserts on', !!tyUpsert2 && ((tyUpsert2.update && tyUpsert2.update.value === 'on') || (tyUpsert2.create && tyUpsert2.create.value === 'on')));

  // I6/I7: deliver honors the switch for THANK_YOU_AUTO only
  state.appSettingRow = { key: 'thankYouStatus', value: 'off' };
  resetDeliver();
  r = await wa.sendMessage('9876543210', 'Thanks for visiting!', { triggerType: 'THANK_YOU_AUTO', userId: 'u1', templateName: 'thank_you', messageType: 'TRANSACTIONAL' });
  check('I6 switch off -> thank-you SKIPPED', r.status === 'SKIPPED' && /Thank-you messages are off/.test(r.errorMessage) && nSock() === 0 && nLogs() === 0);
  state.appSettingRow = { key: 'thankYouStatus', value: 'on' };
  resetDeliver();
  r = await wa.sendMessage('9876543210', 'Thanks for visiting!', { triggerType: 'THANK_YOU_AUTO', userId: 'u1', templateName: 'thank_you', messageType: 'TRANSACTIONAL' });
  check('I7 switch on -> thank-you SENT', r.status === 'SENT' && nSock() === 1);
  // switch must not affect other triggers (off row, non-thank-you trigger)
  state.appSettingRow = { key: 'thankYouStatus', value: 'off' };
  resetDeliver();
  r = await wa.sendMessage('9876543210', 'Appointment confirmed', { triggerType: 'MANUAL', userId: 'u1', templateName: 'custom', messageType: 'TRANSACTIONAL' });
  check('I8 manual transactional unaffected by switch-off', r.status === 'SENT');
  state.appSettingRow = null;

  /* ---------- G. create-customer requires consent ---------- */
  const uc = require('./src/controllers/users.controller.js');
  function mockRes() {
    const r = { code: null, body: null };
    r.status = (c) => { r.code = c; return r; };
    r.json = (b) => { r.body = b; return r; };
    return r;
  }
  let cap;
  await uc.createUser({ body: { name: 'A', wpNo: '9876543210' } }, mockRes(), (err) => { cap = { err }; });
  check('G1 create without marketingOptIn -> zod required', cap && cap.err && /marketingOptIn/.test(cap.err.message));

  cap = null;
  const r1 = mockRes();
  await uc.createUser({ body: { name: 'A', wpNo: '9876543210', marketingOptIn: true } }, r1, (err) => { cap = { err }; });
  check('G2 opt-in -> 201 + SALON_DESK consent fields', !cap && r1.code === 201 && calls.userCreate.marketingOptIn === true && calls.userCreate.marketingOptInSource === 'SALON_DESK' && calls.userCreate.marketingOptedInAt instanceof Date);

  cap = null;
  const r2 = mockRes();
  await uc.createUser({ body: { name: 'B', wpNo: '9876543211', marketingOptIn: false } }, r2, (err) => { cap = { err }; });
  check('G3 decline -> 201, no consent timestamp fabricated', !cap && r2.code === 201 && calls.userCreate.marketingOptIn === undefined && calls.userCreate.marketingOptOutAt === undefined);

  /* ---------- H. admin credential change (DB-backed, no redeploy) ---------- */
  const bcrypt = require('bcryptjs');
  process.env.JWT_SECRET = 'test-secret';
  process.env.ADMIN_USERNAME = 'DemoAdmin';
  process.env.ADMIN_PASSWORD_HASH = bcrypt.hashSync('admin123', 10);
  const ac = require('./src/controllers/auth.controller.js');
  const acRes = () => mockRes();

  // H1: env fallback login (fresh install, no DB row)
  state.adminAuthRow = null;
  let res = acRes();
  await ac.login({ body: { username: 'DemoAdmin', password: 'admin123' } }, res, (e) => { cap = { err: e }; });
  check('H1 env fallback login works', !cap && res.body && !!res.body.token);

  // H1b: successful env login self-heals — copies env creds into AppSetting.adminAuth
  const seededCred = calls.upserts.filter((u) => u.where && u.where.key === 'adminAuth').pop();
  let seededVal = null;
  try { seededVal = seededCred ? JSON.parse(seededCred.update.value || seededCred.create.value) : null; } catch (_) {}
  check('H1b env login bootstraps adminAuth row', !!seededVal && seededVal.username === 'DemoAdmin' && bcrypt.compareSync('admin123', seededVal.hash));
  check('H1b bootstrap stores no plaintext password', !!seededVal && !JSON.stringify(seededVal).includes('admin123'));

  // H2: wrong password rejected
  cap = null; res = acRes();
  await ac.login({ body: { username: 'DemoAdmin', password: 'wrong' } }, res, (e) => { cap = { err: e }; });
  check('H2 wrong password -> 401', !cap && res.code === 401);

  // H3: DB override wins over env
  state.adminAuthRow = { key: 'adminAuth', value: JSON.stringify({ username: 'Boss', hash: bcrypt.hashSync('newpass99', 10) }) };
  cap = null; res = acRes();
  await ac.login({ body: { username: 'DemoAdmin', password: 'admin123' } }, res, (e) => { cap = { err: e }; });
  check('H3 old env creds rejected once DB row exists', !cap && res.code === 401);
  cap = null; res = acRes();
  await ac.login({ body: { username: 'Boss', password: 'newpass99' } }, res, (e) => { cap = { err: e }; });
  check('H3 DB creds accepted', !cap && res.body && !!res.body.token);

  // H4: change requires CORRECT current credentials
  state.adminAuthRow = null; // back to env creds
  cap = null; res = acRes();
  await ac.changeCredentials({ body: { currentUsername: 'DemoAdmin', currentPassword: 'guess123', newPassword: 'secret999' }, admin: { username: 'DemoAdmin' } }, res, (e) => { cap = { err: e }; });
  check('H4 wrong current password -> 401', !cap && res.code === 401);

  // H5: valid change -> upsert hashed, no plaintext
  cap = null; res = acRes();
  await ac.changeCredentials({ body: { currentUsername: 'DemoAdmin', currentPassword: 'admin123', newUsername: 'SalonBoss', newPassword: 'secret999' }, admin: { username: 'DemoAdmin' } }, res, (e) => { cap = { err: e }; });
  const credUpsert = calls.upserts.filter((u) => u.where && u.where.key === 'adminAuth').pop();
  let credVal = null;
  try { credVal = credUpsert ? JSON.parse(credUpsert.update.value || credUpsert.create.value) : null; } catch (_) {}
  check('H5 change ok + upsert adminAuth', !cap && res.body && res.body.ok === true && !!credVal);
  check('H5 stored username = SalonBoss', credVal && credVal.username === 'SalonBoss');
  check('H5 stored hash verifies new password', credVal && bcrypt.compareSync('secret999', credVal.hash));
  check('H5 no plaintext password stored', credVal && !JSON.stringify(credVal).includes('secret999'));

  // H6: changed creds take effect immediately for next login
  state.adminAuthRow = credUpsert ? { key: 'adminAuth', value: credUpsert.update.value || credUpsert.create.value } : null;
  cap = null; res = acRes();
  await ac.login({ body: { username: 'SalonBoss', password: 'secret999' } }, res, (e) => { cap = { err: e }; });
  check('H6 login with NEW credentials works', !cap && res.body && !!res.body.token);
  cap = null; res = acRes();
  await ac.login({ body: { username: 'DemoAdmin', password: 'admin123' } }, res, (e) => { cap = { err: e }; });
  check('H6 OLD credentials now rejected', !cap && res.code === 401);

  // H7: validation
  cap = null; res = acRes();
  await ac.changeCredentials({ body: { currentUsername: 'SalonBoss', currentPassword: 'secret999' }, admin: { username: 'SalonBoss' } }, res, (e) => { cap = { err: e }; });
  check('H7 nothing-to-change -> error', cap && cap.err && /newUsername and\/or/.test(cap.err.message));
  cap = null; res = acRes();
  await ac.changeCredentials({ body: { currentUsername: 'SalonBoss', currentPassword: 'secret999', newPassword: 'short' }, admin: { username: 'SalonBoss' } }, res, (e) => { cap = { err: e }; });
  check('H7 password < 8 chars rejected', cap && cap.err && /at least 8/.test(cap.err.message));

  // H8: getMe returns effective username
  cap = null; res = acRes();
  await ac.getMe({}, res, (e) => { cap = { err: e }; });
  check('H8 getMe returns effective username', !cap && res.body && res.body.username === 'SalonBoss');

  state.adminAuthRow = null;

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
