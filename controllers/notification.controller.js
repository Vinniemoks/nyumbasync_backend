/**
 * Notification Controller
 * Handles notification operations for all stakeholders
 */

const { isValidObjectId } = require('mongoose');
const Notification = require('../models/notification.model');
const notificationService = require('../services/notification.service');
const logger = require('../utils/logger');
const User = require('../models/user.model');

const mine = (req, id) => ({ _id: id, recipient: req.user?._id || req.tenantContact?._id || null });

// Addresses that name a user are for that user alone.
exports.ownOnly = (req, res, next) => (String(req.params.userId) === String(req.user?._id || req.user?.id)
  ? next()
  : res.status(403).json({ success: false, error: 'These notifications belong to someone else' }));

/**
 * Get all notifications for authenticated user
 * GET /api/notifications
 */
exports.getNotifications = async (req, res) => {
  try {
    const {
      page = 1,
      limit = 20,
      unreadOnly = false,
      type,
      category
    } = req.query;

    const contactId = req.user?._id || req.tenantContact?._id;

    const options = {
      unreadOnly: unreadOnly === 'true',
      type,
      category,
      limit: parseInt(limit)
    };

    const notifications = await Notification.getByRecipient(contactId, options);
    const unreadCount = await Notification.getUnreadCount(contactId);

    res.json({
      success: true,
      data: notifications,
      unreadCount,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit)
      }
    });
  } catch (error) {
    logger.error(`Error getting notifications: ${error.message}`);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
};

exports.getUserNotifications = (req, res) => exports.getNotifications(req, res);

exports.deleteAllNotifications = async (req, res) => {
  const { deletedCount } = await Notification.deleteMany({ recipient: req.params.userId });
  res.json({ success: true, deleted: deletedCount });
};

// What the person wants to hear about, kept on their account.
const CHOICES = ['newListings', 'rentReminders', 'maintenanceUpdates', 'marketingEmails'];
const choicesOf = (user) => Object.fromEntries(CHOICES.map((c) => [c, !!user.notificationPreferences?.[c]]));

exports.getPreferences = async (req, res) => {
  res.json({ success: true, data: choicesOf(await User.findById(req.params.userId)) });
};

exports.updatePreferences = async (req, res) => {
  const asked = req.body?.preferences || req.body || {};
  const set = Object.fromEntries(CHOICES.filter((c) => typeof asked[c] === 'boolean').map((c) => [`notificationPreferences.${c}`, asked[c]]));
  if (!Object.keys(set).length) return res.status(400).json({ success: false, error: `Choose at least one of: ${CHOICES.join(', ')}` });
  return res.json({ success: true, data: choicesOf(await User.findByIdAndUpdate(req.params.userId, { $set: set }, { new: true })) });
};

/**
 * Get single notification
 * GET /api/notifications/:id
 */
exports.getNotificationById = async (req, res) => {
  try {
    if (!isValidObjectId(req.params.id)) return res.status(404).json({ success: false, error: 'Notification not found' });
    const notification = await Notification.findOne(mine(req, req.params.id))
      .populate('relatedEntity.entityId');

    if (!notification) {
      return res.status(404).json({
        success: false,
        error: 'Notification not found'
      });
    }

    res.json({
      success: true,
      data: notification
    });
  } catch (error) {
    logger.error(`Error getting notification: ${error.message}`);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
};

/**
 * Mark notification as read
 * PUT /api/notifications/:id/read
 */
exports.markAsRead = async (req, res) => {
  try {
    // Route param is :notificationId; accept :id too for robustness.
    const notification = await Notification.findOne(mine(req, req.params.notificationId || req.params.id));

    if (!notification) {
      return res.status(404).json({
        success: false,
        error: 'Notification not found'
      });
    }

    await notification.markAsRead();

    res.json({
      success: true,
      message: 'Notification marked as read',
      data: notification
    });
  } catch (error) {
    logger.error(`Error marking notification as read: ${error.message}`);
    res.status(400).json({
      success: false,
      error: error.message
    });
  }
};

/**
 * Mark all notifications as read
 * PUT /api/notifications/mark-all-read
 */
exports.markAllAsRead = async (req, res) => {
  try {
    const contactId = req.user?._id || req.tenantContact?._id;

    const result = await Notification.markAllAsRead(contactId);

    res.json({
      success: true,
      message: 'All notifications marked as read',
      data: result
    });
  } catch (error) {
    logger.error(`Error marking all as read: ${error.message}`);
    res.status(400).json({
      success: false,
      error: error.message
    });
  }
};

/**
 * Get unread count
 * GET /api/notifications/unread-count
 */
exports.getUnreadCount = async (req, res) => {
  try {
    const contactId = req.user?._id || req.tenantContact?._id;

    const count = await Notification.getUnreadCount(contactId);

    res.json({
      success: true,
      data: { count }
    });
  } catch (error) {
    logger.error(`Error getting unread count: ${error.message}`);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
};

/**
 * Delete notification
 * DELETE /api/notifications/:id
 */
exports.deleteNotification = async (req, res) => {
  try {
    const notification = await Notification.findOneAndDelete(mine(req, req.params.notificationId || req.params.id));

    if (!notification) {
      return res.status(404).json({
        success: false,
        error: 'Notification not found'
      });
    }

    res.json({
      success: true,
      message: 'Notification deleted successfully'
    });
  } catch (error) {
    logger.error(`Error deleting notification: ${error.message}`);
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
};

/**
 * Send test notification (admin only)
 * POST /api/notifications/test
 */
exports.sendTestNotification = async (req, res) => {
  try {
    const { recipientId, type, title, message } = req.body;

    const notification = await notificationService.sendNotification({
      recipientId,
      recipientRole: 'tenant',
      type: type || 'system_alert',
      priority: 'medium',
      title: title || 'Test Notification',
      message: message || 'This is a test notification',
      channels: { inApp: true, email: true, sms: false }
    });

    res.json({
      success: true,
      message: 'Test notification sent',
      data: notification
    });
  } catch (error) {
    logger.error(`Error sending test notification: ${error.message}`);
    res.status(400).json({
      success: false,
      error: error.message
    });
  }
};

module.exports = exports;
