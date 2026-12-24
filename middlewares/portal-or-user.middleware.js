// For addresses shared by the tenant portal (its own sessions) and normal
// accounts: one of the two must be signed in. Anonymous callers get a 401.
const { optionalTenantAuth } = require('./tenant-portal-auth.middleware');
const { authenticate, authMiddleware } = require('./auth.middleware');

const portalOr = (check) => [optionalTenantAuth, (req, res, next) => (req.tenantContact ? next() : check(req, res, next))];

module.exports = {
  portalOrUser: portalOr(authMiddleware),
  portalOrStaff: portalOr(authenticate(['landlord', 'manager', 'agent', 'admin', 'super_admin'])),
  staffOnly: (req, res, next) => (req.user ? next() : res.status(403).json({ success: false, error: 'Only property staff can do this' })),
};
