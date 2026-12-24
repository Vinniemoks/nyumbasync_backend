/**
 * Maintenance Request Routes
 */

const express = require('express');
const router = express.Router();
const maintenanceController = require('../controllers/maintenance-request.controller');
const MaintenanceRequest = require('../models/maintenance-request.model');
const { portalOrStaff, staffOnly } = require('../middlewares/portal-or-user.middleware');
const { byProperty, isId } = require('../utils/scope');

// Portal tenants see their own requests; staff see those on their properties.
router.use(portalOrStaff);
router.use(async (req, res, next) => {
  try {
    req.scope = req.tenantContact ? { tenant: req.tenantContact._id } : await byProperty(req.user);
    next();
  } catch (error) { next(error); }
});
router.param('id', async (req, res, next, id) => {
  try {
    const found = isId(id) && await MaintenanceRequest.exists({ $and: [{ _id: id }, req.scope] });
    return found ? next() : res.status(404).json({ success: false, error: 'Maintenance request not found' });
  } catch (error) { return next(error); }
});

const ownProperty = async (req, res, next) => {
  const { propertyIdsFor } = require('../utils/scope');
  const mine = (await propertyIdsFor(req.user)).some((p) => String(p) === req.params.propertyId);
  return mine ? next() : res.status(404).json({ success: false, error: 'Property not found' });
};

// Special routes (must come before :id routes)
router.get('/by-tenant/:tenantId', maintenanceController.getByTenant);
router.get('/by-property/:propertyId', maintenanceController.getByProperty);
router.get('/open', maintenanceController.getOpenRequests);
router.get('/overdue', maintenanceController.getOverdueRequests);
router.get('/emergency', maintenanceController.getEmergencyRequests);
router.get('/stats/property/:propertyId', staffOnly, ownProperty, maintenanceController.getStatsByProperty);

// CRUD routes
router.get('/', maintenanceController.getAllRequests);
router.get('/:id', maintenanceController.getRequestById);
router.post('/', maintenanceController.createRequest);
router.put('/:id', staffOnly, maintenanceController.updateRequest);

// Request actions
router.post('/:id/acknowledge', staffOnly, maintenanceController.acknowledgeRequest);
router.post('/:id/schedule', staffOnly, maintenanceController.scheduleRequest);
router.post('/:id/assign', staffOnly, maintenanceController.assignVendor);
router.post('/:id/start', staffOnly, maintenanceController.startWork);
router.post('/:id/complete', staffOnly, maintenanceController.completeWork);
router.post('/:id/close', maintenanceController.closeRequest);
router.post('/:id/cancel', maintenanceController.cancelRequest);
router.post('/:id/updates', maintenanceController.addUpdate);
router.post('/:id/feedback', maintenanceController.submitFeedback);

module.exports = router;
