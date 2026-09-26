const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth.middleware');
const { sendMessage, listMessageLogs } = require('../controllers/messages.controller');
const {
  getBroadcastStatus,
  startBroadcast,
  broadcastAction,
} = require('../controllers/broadcast.controller');

router.post('/send-wp-message', auth, sendMessage);
router.get('/message-logs', auth, listMessageLogs);

router.get('/broadcast', auth, getBroadcastStatus);
router.post('/broadcast', auth, startBroadcast);
router.post('/broadcast/:action', auth, broadcastAction);

module.exports = router;
