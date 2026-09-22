const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth.middleware');
const { listVisits, createVisit } = require('../controllers/visits.controller');

router.get('/', auth, listVisits);
router.post('/', auth, createVisit);

module.exports = router;
