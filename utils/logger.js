const winston = require('winston');

const logger = winston.createLogger({
  transports: [
    new winston.transports.Console(),
    // Add other transports like file, database, etc. here
  ],
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json()
  ),
  // Add logging levels here
  level: 'info',
});

const logTransaction = (type, data) => {
  logger.info(`TRANSACTION_TYPE: ${type}, DATA: ${JSON.stringify(data)}`);
};

const logAdminActivity = (actorId, action, meta = {}) => {
  logger.info({
    event: 'ADMIN_ACTIVITY',
    actorId: actorId ? String(actorId) : null,
    action,
    meta,
    timestamp: new Date().toISOString(),
  });
};

// Called from response 'finish' listeners, where a throw would stop the server.
const logActivity = (activity = {}) => {
  logger.info({ event: 'ACTIVITY', ...activity });
};

const logUserActivity = (userId, action, meta = {}) => {
  logger.info({ event: 'USER_ACTIVITY', userId: userId ? String(userId) : null, action, meta });
};

// Export logger as default and also export helpers
module.exports = logger;
module.exports.logTransaction = logTransaction;
module.exports.logAdminActivity = logAdminActivity;
module.exports.logActivity = logActivity;
module.exports.logUserActivity = logUserActivity;
