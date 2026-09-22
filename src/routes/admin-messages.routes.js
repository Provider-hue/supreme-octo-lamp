const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth.middleware');
const { sendMessage, listMessageLogs } = require('../controllers/messages.controller');

router.post('/send-wp-message', auth, sendMessage);
router.get('/message-logs', auth, listMessageLogs);

module.exports = router;
