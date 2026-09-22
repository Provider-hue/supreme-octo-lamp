const express = require('express');
const router = express.Router();
const { createReview, listReviews } = require('../controllers/reviews.controller');

router.get('/', listReviews);
router.post('/', createReview);

module.exports = router;
