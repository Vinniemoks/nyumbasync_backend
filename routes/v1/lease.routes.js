const asyncHandler = require('express-async-handler');
const { authenticate, authMiddleware } = require('../../middlewares/auth.middleware');
const { uploadSingle } = require('../../middlewares/upload.middleware');
const leaseController = require('../../controllers/lease.controller');

module.exports = [
  // Get all leases
  {
    method: 'GET',
    path: '/',
    handler: [authMiddleware, asyncHandler(leaseController.getAllLeases)],
    config: { source: 'lease.routes' }
  },

  // Literal single-segment GETs MUST precede '/:id' or they're parsed as an id
  // and 500 on the ObjectId cast.
  {
    method: 'GET',
    path: '/landlord',
    handler: [authMiddleware, asyncHandler(leaseController.getMyLeases)],
    config: { source: 'lease.routes' }
  },
  {
    method: 'GET',
    path: '/templates',
    handler: [authenticate(['landlord', 'manager']), asyncHandler(leaseController.getLeaseTemplates)],
    config: { source: 'lease.routes' }
  },

  // Get lease by ID
  {
    method: 'GET',
    path: '/:id',
    handler: [authMiddleware, asyncHandler(leaseController.getLeaseById)],
    config: { source: 'lease.routes' }
  },
  
  // Create new lease
  {
    method: 'POST',
    path: '/',
    handler: [authenticate(['landlord', 'manager']), asyncHandler(leaseController.createLease)],
    config: { source: 'lease.routes' }
  },
  
  // Update lease
  {
    method: 'PUT',
    path: '/:id',
    handler: [authenticate(['landlord', 'manager']), asyncHandler(leaseController.updateLease)],
    config: { source: 'lease.routes' }
  },
  
  // Delete lease
  {
    method: 'DELETE',
    path: '/:id',
    handler: [authenticate(['landlord', 'manager']), asyncHandler(leaseController.deleteLease)],
    config: { source: 'lease.routes' }
  },
  
  // Get leases by landlord
  {
    method: 'GET',
    path: '/landlord/:landlordId',
    handler: [authenticate(['landlord', 'manager']), asyncHandler(leaseController.getLeasesByLandlord)],
    config: { source: 'lease.routes' }
  },
  
  // Get leases by tenant
  {
    method: 'GET',
    path: '/tenant/:tenantId',
    handler: [authMiddleware, asyncHandler(leaseController.getLeasesByTenant)],
    config: { source: 'lease.routes' }
  },
  
  // Get leases by property
  {
    method: 'GET',
    path: '/property/:propertyId',
    handler: [authMiddleware, asyncHandler(leaseController.getLeasesByProperty)],
    config: { source: 'lease.routes' }
  },
  
  // Sign lease
  {
    method: 'POST',
    path: '/:leaseId/sign',
    handler: [authMiddleware, asyncHandler(leaseController.signLease)],
    config: { source: 'lease.routes' }
  },
  
  // Renew lease
  {
    method: 'POST',
    path: '/:leaseId/renew',
    handler: [authenticate(['landlord', 'manager']), asyncHandler(leaseController.renewLease)],
    config: { source: 'lease.routes' }
  },
  
  // Terminate lease
  {
    method: 'POST',
    path: '/:leaseId/terminate',
    handler: [authenticate(['landlord', 'manager']), asyncHandler(leaseController.terminateLease)],
    config: { source: 'lease.routes' }
  },
  
  // Get lease documents
  {
    method: 'GET',
    path: '/:leaseId/documents',
    handler: [authMiddleware, asyncHandler(leaseController.getLeaseDocuments)],
    config: { source: 'lease.routes' }
  },
  
  // Upload lease document
  {
    method: 'POST',
    path: '/:leaseId/documents',
    handler: [authenticate(['landlord', 'manager']), ...uploadSingle('file'), asyncHandler(leaseController.uploadLeaseDocument)],
    config: { source: 'lease.routes' }
  },
  
  // Get specific lease document
  {
    method: 'GET',
    path: '/:leaseId/documents/:documentId',
    handler: [authMiddleware, asyncHandler(leaseController.getLeaseDocument)],
    config: { source: 'lease.routes' }
  },
  
  // Download lease document
  {
    method: 'GET',
    path: '/:leaseId/documents/:documentId/download',
    handler: [authMiddleware, asyncHandler(leaseController.downloadLeaseDocument)],
    config: { source: 'lease.routes' }
  },
  
  // Generate lease from template ('/templates' GET is declared up top, before '/:id')
  {
    method: 'POST',
    path: '/templates/:templateId/generate',
    handler: [authenticate(['landlord', 'manager']), asyncHandler(leaseController.generateLeaseFromTemplate)],
    config: { source: 'lease.routes' }
  }
];
