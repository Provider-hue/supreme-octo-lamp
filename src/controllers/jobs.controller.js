const { runBirthdayCheck, runReengagementCheck } = require('../services/scheduler.service');
const { getStatus } = require('../services/whatsapp.service');

async function dailyJob(req, res) {
  res.setTimeout(12000);

  try {
    const wa = getStatus().status;

    if (wa !== 'connected') {
      return res.status(200).json({
        ok: true,
        whatsapp: wa,
        skipped: true,
        note: wa === 'qr' ? 'Scan QR at /whatsapp' : 'Bot not connected',
      });
    }

    const birthday = await Promise.race([
      runBirthdayCheck(),
      new Promise((resolve) => setTimeout(() => resolve({ total: 0, sent: 0, failed: 0, timedOut: true }), 9000)),
    ]);

    const reengagement = await Promise.race([
      runReengagementCheck(),
      new Promise((resolve) => setTimeout(() => resolve({ total: 0, sent: 0, failed: 0, timedOut: true }), 9000)),
    ]);

    return res.status(200).json({ ok: true, whatsapp: wa, birthday, reengagement });
  } catch (err) {
    console.error('dailyJob error', err?.message || err);
    return res.status(200).json({ ok: false, error: 'job failed' });
  }
}

module.exports = { dailyJob };
