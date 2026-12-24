const asyncHandler = require('express-async-handler');
const { authMiddleware } = require('../../middlewares/auth.middleware');
const messageController = require('../../controllers/message.controller');

module.exports = [
  // Get conversations for user
  {
    method: 'GET',
    path: '/conversations/:userId',
    handler: [authMiddleware, asyncHandler(messageController.getUserConversations)],
    config: { source: 'message.routes' }
  },
  
  // Get conversation details
  {
    method: 'GET',
    path: '/conversations/details/:conversationId',
    handler: [authMiddleware, asyncHandler(messageController.getConversationDetails)],
    config: { source: 'message.routes' }
  },
  
  // Get messages in conversation
  {
    method: 'GET',
    path: '/:conversationId',
    handler: [authMiddleware, asyncHandler(messageController.getConversationMessages)],
    config: { source: 'message.routes' }
  },
  
  // Send message
  {
    method: 'POST',
    path: '/send',
    handler: [authMiddleware, asyncHandler(messageController.sendMessage)],
    config: { source: 'message.routes' }
  },
  
  // Mark messages as read
  {
    method: 'PUT',
    path: '/:conversationId/read',
    handler: [authMiddleware, asyncHandler(messageController.markMessagesAsRead)],
    config: { source: 'message.routes' }
  },
  
  // Get unread message count
  {
    method: 'GET',
    path: '/unread-count/:userId',
    handler: [authMiddleware, asyncHandler(messageController.getUnreadCount)],
    config: { source: 'message.routes' }
  },
  
  // Create new conversation
  {
    method: 'POST',
    path: '/conversations',
    handler: [authMiddleware, asyncHandler(messageController.createConversation)],
    config: { source: 'message.routes' }
  },
  
  // Upload message attachment
  {
    method: 'POST',
    path: '/attachments',
    handler: [authMiddleware, asyncHandler(messageController.uploadAttachment)],
    config: { source: 'message.routes' }
  },
  
  // Delete message
  {
    method: 'DELETE',
    path: '/:messageId',
    handler: [authMiddleware, asyncHandler(messageController.deleteMessage)],
    config: { source: 'message.routes' }
  },
  
  // Search messages in conversation
  {
    method: 'GET',
    path: '/:conversationId/search',
    handler: [authMiddleware, asyncHandler(messageController.searchMessages)],
    config: { source: 'message.routes' }
  }
];
