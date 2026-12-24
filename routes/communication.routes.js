/**
 * Communication Routes
 */

const express = require('express');
const router = express.Router();
const communicationController = require('../controllers/communication.controller');
const { portalOrUser } = require('../middlewares/portal-or-user.middleware');
const { authenticate } = require('../middlewares/auth.middleware');

// Signed in one way or the other, to allow both landlord and tenant access
router.use(portalOrUser);

// Special routes
router.get('/unread-count', communicationController.getUnreadCount);
router.put('/mark-all-read', communicationController.markAllAsRead);
router.get('/search', communicationController.searchMessages);
router.get('/thread/:threadId', communicationController.getThread);
router.get('/property/:propertyId', communicationController.getPropertyCommunications);
// Privileged: broadcasting to users must not be anonymous (assessment C5).
router.post('/broadcast', authenticate(['admin', 'super_admin', 'landlord', 'manager']), communicationController.broadcastMessage);

// CRUD routes
router.get('/', communicationController.getMessages);
router.post('/', communicationController.sendMessage);
router.post('/:id/reply', communicationController.replyToMessage);
router.put('/:id/read', communicationController.markAsRead);
router.delete('/:id', communicationController.deleteMessage);

module.exports = router;
