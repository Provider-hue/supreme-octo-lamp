const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth.middleware');
const {
  listUsers,
  createUser,
  getUser,
  updateUser,
  deleteUser,
  setConsent,
  bulkConsent,
} = require('../controllers/users.controller');

// consent changes: POST-only + auth (never GET-mutable)
router.post('/bulk-consent', auth, bulkConsent);
router.post('/:id/consent', auth, setConsent);

// customer data requires admin session (was unauthenticated — fixed per security audit)
router.get('/', auth, listUsers);
router.post('/', auth, createUser);
router.get('/:id', auth, getUser);
router.patch('/:id', auth, updateUser);
router.delete('/:id', auth, deleteUser);

module.exports = router;
