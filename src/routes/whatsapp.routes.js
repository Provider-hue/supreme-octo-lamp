const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth.middleware');
const { getStatus, getQR, connect, disconnect } = require('../services/whatsapp.service');

router.get('/status', (req, res) => {
  res.json(getStatus());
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
