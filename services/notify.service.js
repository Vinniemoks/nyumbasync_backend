// In-app notification for a signed-in user. Never fails the request it is part of.
const Notification = require('../models/notification.model');
const logger = require('../utils/logger');

const ROLE = { manager: 'property_manager', super_admin: 'admin' };

exports.notifyUser = async (user, { role, type = 'system_alert', title, message, category = 'alert', priority = 'medium', actionUrl }) => {
  if (!user) return null;
  const id = user._id || user;
  try {
    const note = await Notification.create({
      recipient: id, recipientRole: ROLE[role] || role || 'tenant', type, title, message: String(message || title).slice(0, 1000), category, priority, actionUrl, status: 'sent', sentAt: new Date(),
    });
    require('../websocket/server').sendToUser(String(id), 'notification', { id: note._id, type, title, message, actionUrl });
    return note;
  } catch (error) {
    logger.error(`Could not notify ${id}: ${error.message}`);
    return null;
  }
};

// The people who look after a property: its landlord, agent and manager.
exports.notifyStaff = (property, details) => {
  const people = new Map();
  for (const role of ['landlord', 'agent', 'manager']) {
    const person = property?.[role];
    if (person && !people.has(String(person._id || person))) people.set(String(person._id || person), role);
  }
  return Promise.all([...people].map(([id, role]) => exports.notifyUser(id, { ...details, role })));
};
