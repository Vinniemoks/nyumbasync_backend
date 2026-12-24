// Rent is late from the day after it is due, not during the due date itself.
exports.dayStart = (d = new Date()) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
exports.isLate = (due, now = new Date()) => !!due && new Date(due) < exports.dayStart(now);
