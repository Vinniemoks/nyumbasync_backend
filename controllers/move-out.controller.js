const MoveOutRequest = require('../models/move-out-request.model');
const Lease = require('../models/lease.model');
const Property = require('../models/property.model');
const { notifyStaff } = require('../services/notify.service');
const logger = require('../utils/logger');
const emailService = require('../services/email.service');
const smsService = require('../services/sms.service');

const OPEN = ['pending', 'approved', 'inspection_scheduled', 'inspection_completed'];

// Submit move-out request
exports.submitMoveOutRequest = async (req, res) => {
  try {
    const userId = req.user.id;
    const { propertyId, leaseId, moveOutDate, reason, forwardingAddress } = req.body;

    // propertyId, leaseId, moveOutDate and reason are required by the model.
    if (!propertyId || !leaseId || !moveOutDate || !reason) {
      return res.status(400).json({ error: 'propertyId, leaseId, moveOutDate and reason are required' });
    }

    const lease = await Lease.findOne({ _id: leaseId, tenant: userId, property: propertyId });
    if (!lease) return res.status(404).json({ error: 'That lease was not found on your account' });
    if (await MoveOutRequest.exists({ tenant: userId, status: { $in: OPEN } })) {
      return res.status(409).json({ error: 'You already have a move-out request open' });
    }

    const moveOutRequest = await MoveOutRequest.create({
      tenant: userId,
      property: propertyId,
      lease: leaseId,
      moveOutDate,
      reason,
      forwardingAddress,
      // referenceNumber is required and has no schema default — generate one.
      referenceNumber: `MO-${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}`,
      status: 'pending',
      stakeholderNotified: true,
      notifiedAt: new Date()
    });
    
    // Populate for response
    await moveOutRequest.populate('tenant', 'firstName lastName email phone');
    await moveOutRequest.populate('property', 'address unitNumber');
    
    await notifyStaff(await Property.findById(propertyId), {
      type: 'tenant_move_out_notice', category: 'lease', title: `${moveOutRequest.tenant?.firstName || 'A tenant'} wants to move out`,
      message: `${lease.unit ? `House ${lease.unit}, ` : ''}on ${new Date(moveOutDate).toDateString()}. ${reason}`
    });

    // Send notification to tenant
    try {
      await smsService.sendMoveOutConfirmationSMS(moveOutRequest.tenant, moveOutRequest);
    } catch (error) {
      logger.error('Error sending move-out SMS:', error);
    }
    
    res.status(201).json({
      success: true,
      referenceNumber: moveOutRequest.referenceNumber,
      moveOutRequest: {
        id: moveOutRequest._id,
        referenceNumber: moveOutRequest.referenceNumber,
        propertyId: moveOutRequest.property._id,
        leaseId: moveOutRequest.lease,
        moveOutDate: moveOutRequest.moveOutDate,
        reason: moveOutRequest.reason,
        status: moveOutRequest.status,
        submittedAt: moveOutRequest.createdAt,
        stakeholderNotified: moveOutRequest.stakeholderNotified
      }
    });
  } catch (error) {
    logger.error('Error submitting move-out request:', error);
    res.status(500).json({ error: 'Failed to submit move-out request' });
  }
};

// Get move-out status
exports.getMoveOutStatus = async (req, res) => {
  try {
    const { requestId } = req.params;
    const userId = req.user.id;
    
    const moveOutRequest = await MoveOutRequest.findOne({
      _id: requestId,
      tenant: userId
    })
      .populate('tenant', 'firstName lastName email phone')
      .populate('property', 'address unitNumber')
      .populate('inspectionScheduled.inspector', 'firstName lastName phone');
    
    if (!moveOutRequest) {
      return res.status(404).json({ error: 'Move-out request not found' });
    }
    
    res.json(moveOutRequest);
  } catch (error) {
    logger.error('Error fetching move-out status:', error);
    res.status(500).json({ error: 'Failed to fetch move-out status' });
  }
};

// Get current move-out request
exports.getCurrentMoveOutRequest = async (req, res) => {
  try {
    const userId = req.user.id;
    
    const latest = (status) => MoveOutRequest.findOne({ tenant: userId, status }).populate('property', 'title address unitNumber').sort('-createdAt');
    // After moving out the request stays in view, so the deposit can be claimed,
    // until the tenant starts a new lease.
    const moveOutRequest = await latest({ $in: OPEN })
      || (!(await Lease.exists({ tenant: userId, status: 'active' })) && await latest('completed')) || null;
    
    res.json(moveOutRequest);
  } catch (error) {
    logger.error('Error fetching current move-out request:', error);
    res.status(500).json({ error: 'Failed to fetch current move-out request' });
  }
};

// Cancel move-out request
exports.cancelMoveOutRequest = async (req, res) => {
  try {
    const { requestId } = req.params;
    const userId = req.user.id;
    
    const request = await MoveOutRequest.findOne({ _id: requestId, tenant: userId });
    if (!request) return res.status(404).json({ error: 'Move-out request not found' });
    if (!OPEN.includes(request.status)) return res.status(409).json({ error: 'This move-out can no longer be cancelled' });
    await request.cancel('Cancelled by the tenant', userId);
    await notifyStaff(await Property.findById(request.property), {
      type: 'tenant_move_out_notice', category: 'lease', title: `${req.user.firstName} is staying after all`, message: `Move-out ${request.referenceNumber} was cancelled.`
    });

    res.json({
      success: true,
      message: 'Move-out request cancelled'
    });
  } catch (error) {
    logger.error('Error cancelling move-out request:', error);
    res.status(500).json({ error: 'Failed to cancel move-out request' });
  }
};

module.exports = exports;
