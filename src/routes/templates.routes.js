const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth.middleware');
const {
  listTemplates,
  createTemplate,
  updateTemplate,
  deleteTemplate,
} = require('../controllers/templates.controller');

router.get('/', auth, listTemplates);
router.post('/', auth, createTemplate);
router.patch('/:id', auth, updateTemplate);
router.delete('/:id', auth, deleteTemplate);

module.exports = router;
