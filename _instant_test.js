/* Send-first flow test: start() must fire a tick IMMEDIATELY (not wait 45-90s).
   Prisma is stubbed via require.cache — no DB, no WhatsApp connection. */
const results = [];
function t(name, ok, extra) {
  results.push((ok ? 'PASS' : 'FAIL') + ': ' + name + (extra ? ' [' + extra + ']' : ''));
}

const calls = { create: 0, cleanupFindMany: 0, tickFindFirst: 0 };
const store = { campaign: null };

const fake = {
  broadcastCampaign: {
    findFirst: async (args) => {
      const w = args && args.where;
      if (w && w.status === 'RUNNING') { calls.tickFindFirst++; return store.campaign; }
      if (w && w.status && w.status.in) return null; // conflict check: nothing active
      return store.campaign;
    },
    findMany: async (args) => {
      if (args && args.where && args.where.imageData && args.where.imageData.not !== undefined) {
        calls.cleanupFindMany++; // cleanupExpiredBanners ran => a tick started
        return [];
      }
      return [];
    },
    create: async (args) => {
      calls.create++;
      store.campaign = Object.assign(
        { id: 'c1', status: 'RUNNING', consecutiveFails: 0, completedAt: null, imageData: null, createdAt: new Date() },
        args.data
      );
      return store.campaign;
    },
    update: async ({ data }) => { Object.assign(store.campaign, data); return store.campaign; },
  },
  messageLog: { count: async () => 0, create: async () => ({}), findMany: async () => [] },
  user: { findMany: async () => [] }, // empty audience => tick completes campaign end-to-end
};

const prismaPath = require.resolve('./src/lib/prisma');
require.cache[prismaPath] = { id: prismaPath, filename: prismaPath, loaded: true, exports: { prisma: fake } };

const svc = require('./src/services/broadcast.service');

(async () => {
  const t0 = Date.now();
  const campaign = await svc.start({ message: 'Hi {name}, test offer' });
  const startMs = Date.now() - t0;

  t('start() resolved fast (not blocked by sending)', startMs < 500, startMs + 'ms');
  t('campaign created RUNNING', campaign && store.campaign && store.campaign.status === 'RUNNING');

  // wait briefly for the setImmediate tick to run
  await new Promise((r) => setTimeout(r, 300));

  t('instant tick fired right after start (no 45-90s wait)', calls.cleanupFindMany >= 1,
    'cleanup runs=' + calls.cleanupFindMany + ', tickFindFirst=' + calls.tickFindFirst);
  t('tick saw the RUNNING campaign', calls.tickFindFirst >= 1);

  const inWindow = (() => { // same IST window rule the engine uses
    const h = new Date(Date.now() + 5.5 * 3600 * 1000).getUTCHours();
    return h >= 10 && h < 20;
  })();
  if (inWindow) {
    t('tick ran end-to-end -> campaign COMPLETED (empty queue)', store.campaign.status === 'COMPLETED', store.campaign.status);
  } else {
    t('outside IST window -> correctly waited at window gate', store.campaign.status === 'RUNNING', store.campaign.status);
  }

  console.log(results.join('\n'));
  const failed = results.filter((x) => x.startsWith('FAIL')).length;
  console.log(failed ? `\n${failed} FAILED` : '\nALL PASS');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.log(results.join('\n')); console.error('RUNNER ERROR:', e); process.exit(1); });
