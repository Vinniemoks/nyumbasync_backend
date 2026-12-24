const express = require('express');
const router = express.Router();
const withdrawalController = require('../../controllers/withdrawal.controller');
const { authenticate } = require('../../middlewares/auth.middleware');

// Only money-collecting roles can see balances or move funds out.
const PAYEE_ROLES = ['landlord', 'manager', 'agent', 'admin'];
// Asking for a code and reading your own history are the same for vendors.
const ANY_PAYEE = [...PAYEE_ROLES, 'vendor'];

router.get('/balance',
  authenticate(PAYEE_ROLES),
  withdrawalController.getBalance
);

// Email a one-time withdrawal code (fallback for accounts without TOTP).
router.post('/otp',
  authenticate(ANY_PAYEE),
  withdrawalController.requestOtp
);

// Create an MFA-verified withdrawal request (M-Pesa or bank).
router.post('/',
  authenticate(PAYEE_ROLES),
  withdrawalController.createWithdrawal
);

router.get('/',
  authenticate(ANY_PAYEE),
  withdrawalController.listWithdrawals
);

// Vendor earnings withdrawal
router.get('/vendor/balance',
  authenticate('vendor'),
  withdrawalController.getVendorBalance
);

router.post('/vendor',
  authenticate('vendor'),
  withdrawalController.createVendorWithdrawal
);

module.exports = router;
