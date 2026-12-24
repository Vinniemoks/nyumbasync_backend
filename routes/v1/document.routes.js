const asyncHandler = require('express-async-handler');
const { authenticate, authMiddleware } = require('../../middlewares/auth.middleware');
const { uploadSingle } = require('../../middlewares/upload.middleware');
const documentController = require('../../controllers/document.controller');

module.exports = [
  // Get all documents
  {
    method: 'GET',
    path: '/',
    handler: [authMiddleware, asyncHandler(documentController.getAllDocuments)],
    config: { source: 'document.routes' }
  },

  // Get document categories — MUST precede '/:id' or 'categories' is parsed
  // as a document id and the ObjectId cast 500s.
  {
    method: 'GET',
    path: '/categories',
    handler: [authMiddleware, asyncHandler(documentController.getDocumentCategories)],
    config: { source: 'document.routes' }
  },

  // Get document by ID
  {
    method: 'GET',
    path: '/:id',
    handler: [authMiddleware, asyncHandler(documentController.getDocumentById)],
    config: { source: 'document.routes' }
  },
  
  // Get documents by tenant
  {
    method: 'GET',
    path: '/tenant/:tenantId',
    handler: [authMiddleware, asyncHandler(documentController.getDocumentsByTenant)],
    config: { source: 'document.routes' }
  },
  
  // Get documents by landlord
  {
    method: 'GET',
    path: '/landlord/:landlordId',
    handler: [authenticate(['landlord', 'manager']), asyncHandler(documentController.getDocumentsByLandlord)],
    config: { source: 'document.routes' }
  },
  
  // Get documents by property
  {
    method: 'GET',
    path: '/property/:propertyId',
    handler: [authMiddleware, asyncHandler(documentController.getDocumentsByProperty)],
    config: { source: 'document.routes' }
  },
  
  // Get documents by lease
  {
    method: 'GET',
    path: '/lease/:leaseId',
    handler: [authMiddleware, asyncHandler(documentController.getDocumentsByLease)],
    config: { source: 'document.routes' }
  },
  
  // Upload document
  {
    method: 'POST',
    path: '/upload',
    handler: [authMiddleware, ...uploadSingle('file'), asyncHandler(documentController.uploadDocument)],
    config: { source: 'document.routes' }
  },
  
  // Download document
  {
    method: 'GET',
    path: '/:documentId/download',
    handler: [authMiddleware, asyncHandler(documentController.downloadDocument)],
    config: { source: 'document.routes' }
  },
  
  // Update document metadata
  {
    method: 'PUT',
    path: '/:documentId',
    handler: [authMiddleware, asyncHandler(documentController.updateDocument)],
    config: { source: 'document.routes' }
  },
  
  // Delete document
  {
    method: 'DELETE',
    path: '/:documentId',
    handler: [authMiddleware, asyncHandler(documentController.deleteDocument)],
    config: { source: 'document.routes' }
  },
  
  // Share document
  {
    method: 'POST',
    path: '/:documentId/share',
    handler: [authMiddleware, asyncHandler(documentController.shareDocument)],
    config: { source: 'document.routes' }
  },
  
  // Get document categories
  {
    method: 'GET',
    path: '/categories',
    handler: [authMiddleware, asyncHandler(documentController.getDocumentCategories)],
    config: { source: 'document.routes' }
  }
];
