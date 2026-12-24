const express = require('express');
const router = express.Router();
const invoiceController = require('../../controllers/invoice.controller');
const { authenticate } = require('../../middlewares/auth.middleware');

// Which invoices each of them may touch is checked against the property.
const MANAGES = authenticate(['landlord', 'manager', 'admin', 'super_admin']);
const READS = authenticate(['tenant', 'landlord', 'manager', 'agent', 'admin', 'super_admin']);

// Landlord: bulk-generate the current month's invoices for active leases.
router.post('/generate',
  MANAGES,
  invoiceController.generateInvoices
);

// Tenant or landlord: list own invoices (role-aware in the controller).
router.get('/',
  READS,
  invoiceController.listInvoices
);

// Single invoice (access-checked in controller).
router.get('/:id',
  READS,
  invoiceController.getInvoice
);

// Downloadable PDF (access-checked in controller).
router.get('/:id/pdf',
  READS,
  invoiceController.downloadInvoicePdf
);

// Landlord: (re)send the invoice email.
router.post('/:id/send',
  MANAGES,
  invoiceController.sendInvoice
);

// Landlord: add water/service line items to a draft, issue it, or remind the tenant.
router.post('/:id/line-items',
  MANAGES,
  invoiceController.addLineItems
);
router.post('/:id/issue',
  MANAGES,
  invoiceController.issueInvoice
);
router.post('/:id/remind',
  MANAGES,
  invoiceController.remindInvoice
);

module.exports = router;
