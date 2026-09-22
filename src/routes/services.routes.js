const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth.middleware');
const {
  listServices,
  createService,
  updateService,
} = require('../controllers/services.controller');

router.get('/', listServices);
router.post('/', auth, createService);
router.patch('/:id', auth, updateService);

module.exports = router;
