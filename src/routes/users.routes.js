const express = require('express');
const router = express.Router();
const auth = require('../middleware/auth.middleware');
const {
  listUsers,
  createUser,
  getUser,
  updateUser,
  deleteUser,
} = require('../controllers/users.controller');

router.get('/', listUsers);
router.post('/', auth, createUser);
router.get('/:id', getUser);
router.patch('/:id', auth, updateUser);
router.delete('/:id', auth, deleteUser);

module.exports = router;
