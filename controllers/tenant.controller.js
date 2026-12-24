const User = require('../models/user.model');
const logger = require('../utils/logger');

// Get tenant profile
exports.getProfile = async (req, res) => {
  try {
    const userId = req.user.id;
    
    const user = await User.findById(userId).select('-password -verificationCode -codeExpires');
    
    if (!user) {
      return res.status(404).json({ error: 'Tenant not found' });
    }
    
    const { homeOf } = require('../utils/scope');
    const home = await homeOf(user);

    res.json({
      id: user._id,
      userId: user._id,
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      phoneNumber: user.phone,
      currentPropertyId: home.property?._id || null,
      currentLeaseId: home.lease?._id || null,
      unit: home.unit,
      emergencyContact: user.emergencyContact || {},
      preferences: user.preferences || {
        notifications: true,
        autoPayEnabled: false
      }
    });
  } catch (error) {
    logger.error('Error fetching tenant profile:', error);
    res.status(500).json({ error: 'Failed to fetch tenant profile' });
  }
};

// Get tenant statistics
exports.getTenantStats = async (req, res) => {
  try {
    const tenantId = req.params.tenantId || req.user.id;
    
    // TODO: Implement actual statistics calculation
    res.json({
      totalPayments: 0,
      pendingPayments: 0,
      maintenanceRequests: 0,
      leaseEndDate: null
    });
  } catch (error) {
    logger.error('Error fetching tenant stats:', error);
    res.status(500).json({ error: 'Failed to fetch tenant statistics' });
  }
};

// The date rent falls due in the month of `from`, or the next month once past.
const nextDue = (day, from) => {
  const on = (offset) => {
    const last = new Date(from.getFullYear(), from.getMonth() + offset + 1, 0).getDate();
    return new Date(from.getFullYear(), from.getMonth() + offset, Math.min(day, last));
  };
  const today = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  return on(0) >= today ? on(0) : on(1);
};
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

// Get current rent status for the authenticated tenant: what is owed on the
// oldest unpaid invoice, or else the next month's rent. 404 without a lease.
exports.getCurrentRent = async (req, res) => {
  try {
    const { homeOf } = require('../utils/scope');
    const Invoice = require('../models/invoice.model');
    const Payment = require('../models/payment.model');
    const { lease, property, unit } = await homeOf(req.user);

    if (!lease) {
      return res.status(404).json({
        error: 'No active lease found',
        message: 'You do not have an active lease. Contact your landlord or property manager.'
      });
    }

    const [owed, lastPayment] = await Promise.all([
      Invoice.find({ tenant: req.user._id, status: { $in: ['issued', 'sent', 'partially_paid', 'overdue'] } }).sort({ dueDate: 1 }),
      Payment.findOne({ tenant: req.user._id, status: { $in: ['completed', 'verified'] } }).sort({ paymentDate: -1 })
    ]);
    const oldest = owed[0];
    const now = new Date();
    const due = oldest ? oldest.dueDate : nextDue(lease.terms?.rentDueDate || 1, now);
    const rent = lease.terms?.rentAmount || property?.rent?.amount || 0;

    res.json({
      amount: oldest ? Math.max(0, oldest.total - oldest.amountPaid) : rent,
      monthlyRent: rent,
      balance: owed.reduce((sum, i) => sum + Math.max(0, i.total - i.amountPaid), 0),
      invoiceId: oldest?._id || null,
      dueDate: isoDay(new Date(due)),
      status: oldest ? (new Date(oldest.dueDate) < now ? 'overdue' : 'due') : 'paid',
      propertyId: property?._id,
      propertyName: property?.title,
      unit,
      leaseId: lease._id,
      landlordId: property?.landlord || lease.landlord,
      lastPaymentDate: lastPayment?.paymentDate || null,
      autopayEnabled: false,
      nextAutopayDate: null,
      nextAutopayAmount: null
    });
  } catch (error) {
    logger.error('Error fetching current rent:', error);
    res.status(500).json({ error: 'Failed to fetch current rent status' });
  }
};

module.exports = exports;
