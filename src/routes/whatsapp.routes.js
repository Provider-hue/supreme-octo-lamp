const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth.middleware');
const { getStatus, getQR, connect, disconnect } = require('../services/whatsapp.service');
const policy = require('../services/policy.service');

router.get('/status', (req, res) => {
  res.json(getStatus());
});

/* Marketing emergency stop (Q3-C): DB toggle + env AND-combined; instant, no redeploy.
   Does NOT affect transactional messaging. */
router.get('/marketing/status', auth, async (req, res, next) => {
  try {
    res.json({
      marketing: (await policy.isMarketingGloballyOn()) ? 'on' : 'off',
      env: policy.isMarketingEnvOn() ? 'on' : 'off',
      db: (await policy.isMarketingDbOn()) ? 'on' : 'off',
      thankYou: (await policy.isThankYouDbOn()) ? 'on' : 'off',
      messaging: String(process.env.MESSAGING_STATUS ?? '1').trim() !== '0' ? 'on' : 'off',
    });
  } catch (err) {
    next(err);
  }
});

router.post('/marketing/disable', auth, async (req, res, next) => {
  try {
    await policy.setMarketingGlobally(false);
    res.json({ marketing: 'off' });
  } catch (err) {
    next(err);
  }
});

router.post('/marketing/enable', auth, async (req, res, next) => {
  try {
    await policy.setMarketingGlobally(true);
    res.json({ marketing: 'on' });
  } catch (err) {
    next(err);
  }
});

/* Thank-you-after-visit switch (AppSetting, instant, no redeploy) */
router.post('/thankyou/disable', auth, async (req, res, next) => {
  try {
    await policy.setThankYouGlobally(false);
    res.json({ thankYou: 'off' });
  } catch (err) {
    next(err);
  }
});

router.post('/thankyou/enable', auth, async (req, res, next) => {
  try {
    await policy.setThankYouGlobally(true);
    res.json({ thankYou: 'on' });
  } catch (err) {
    next(err);
  }
});

router.post('/connect', auth, async (req, res, next) => {
  try {
    const s = await connect();
    res.json(s);
  } catch (err) {
    next(err);
  }
});

router.get('/qr', auth, (req, res) => {
  const qr = getQR();
  if (!qr) return res.status(404).json({ error: 'No QR available' });
  res.json({ qr });
});

router.post('/disconnect', auth, async (req, res, next) => {
  try {
    const s = await disconnect();
    res.json(s);
  } catch (err) {
    next(err);
  }
});

module.exports = router;
