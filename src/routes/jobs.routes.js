const express = require('express');
const router = express.Router();
const cronSecret = require('../middleware/cronSecret.middleware');
const { dailyJob } = require('../controllers/jobs.controller');

router.post('/daily', cronSecret, dailyJob);

module.exports = router;
