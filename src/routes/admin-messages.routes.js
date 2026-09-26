const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth.middleware');
const { sendMessage, listMessageLogs } = require('../controllers/messages.controller');
const {
  getBroadcastStatus,
  startBroadcast,
  broadcastAction,
  uploadBanner,
  getBroadcastBanner,
} = require('../controllers/broadcast.controller');

router.post('/send-wp-message', auth, sendMessage);
router.get('/message-logs', auth, listMessageLogs);

router.get('/broadcast', auth, getBroadcastStatus);
router.post('/broadcast', auth, startBroadcast);
// banner routes MUST precede /broadcast/:action so 'banner' is not eaten as an action
router.get('/broadcast/banner', auth, getBroadcastBanner);
router.post('/broadcast/banner', auth, uploadBanner);
router.post('/broadcast/:action', auth, broadcastAction);

module.exports = router;
