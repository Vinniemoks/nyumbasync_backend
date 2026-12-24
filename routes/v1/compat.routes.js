/**
 * Contract-gap routes.
 *
 * Implements the endpoints that the web/mobile/desktop clients call but no
 * existing route module provides: the /tenant community/guests/utilities/
 * emergency features, the /tenants admin collection, /rent-payments and
 * /reports aliases, and the admin emergency broadcast.
 *
 * Mounted at the v1 root AFTER the specific routers, so it only handles
 * paths the dedicated modules don't.
 */

const express = require('express');
const asyncHandler = require('express-async-handler');
const router = express.Router();

const { authenticate } = require('../../middlewares/auth.middleware');
const Tenant = require('../../models/tenant.model');
const Property = require('../../models/property.model');
const { visibleTo } = require('../../utils/property-access');
const Notification = require('../../models/notification.model');
const paymentController = require('../../controllers/payment.controller');
const {
  Announcement,
  BulletinPost,
  Guest,
  UtilityBill,
  IssueReport,
  EmergencyReport,
  LeaseRenewalRequest,
} = require('../../models/tenant-extras.model');

const { homeOf, byProperty, isId } = require('../../utils/scope');
const { notifyStaff } = require('../../services/notify.service');

const generateAccessCode = () => require('../../utils/secure-random').secureNumericCode(6);
// Notices and posts for the tenant's own building, plus any sent to everyone.
const forMyBuilding = async (user) => ({ property: { $in: [(await homeOf(user)).property?._id, null].filter((x) => x !== undefined) } });

/* ------------------------------------------------------------------ */
/* Tenant community                                                     */
/* ------------------------------------------------------------------ */

router.get('/tenant/announcements', authenticate('tenant'), asyncHandler(async (req, res) => {
  const found = await Announcement.find(await forMyBuilding(req.user))
    .sort({ createdAt: -1 })
    .limit(100)
    .lean();
  const announcements = found.map(({ readBy, ...a }) => ({ ...a, read: (readBy || []).some((id) => String(id) === String(req.user._id)) }));
  res.json({ success: true, announcements });
}));

router.put('/tenant/announcements/:id/read', authenticate('tenant'), asyncHandler(async (req, res) => {
  if (!isId(req.params.id)) return res.status(404).json({ success: false, message: 'Notice not found' });
  await Announcement.updateOne({ $and: [{ _id: req.params.id }, await forMyBuilding(req.user)] }, { $addToSet: { readBy: req.user._id } });
  res.json({ success: true });
}));

router.get('/tenant/bulletin', authenticate('tenant'), asyncHandler(async (req, res) => {
  const posts = await BulletinPost.find(await forMyBuilding(req.user)).sort({ createdAt: -1 }).limit(100).lean();
  res.json({ success: true, posts });
}));

router.post('/tenant/bulletin', authenticate('tenant'), asyncHandler(async (req, res) => {
  const { title, content, category } = req.body;
  if (!title || !content) {
    return res.status(400).json({ success: false, message: 'title and content are required' });
  }
  const { property } = await homeOf(req.user);
  if (!property) return res.status(400).json({ success: false, message: 'You need a home on NyumbaSync to post on its board' });
  const post = await BulletinPost.create({
    property: property._id,
    title,
    content,
    category,
    author: req.user._id,
    authorName: req.user.firstName ? `${req.user.firstName} ${req.user.lastName || ''}`.trim() : undefined,
  });
  res.status(201).json({ success: true, post });
}));

router.delete('/tenant/bulletin/:id', authenticate('tenant'), asyncHandler(async (req, res) => {
  const gone = isId(req.params.id) && await BulletinPost.findOneAndDelete({ _id: req.params.id, author: req.user._id });
  if (!gone) return res.status(404).json({ success: false, message: 'Post not found' });
  res.json({ success: true });
}));

/* ------------------------------------------------------------------ */
/* Guests                                                               */
/* ------------------------------------------------------------------ */

router.get('/tenant/guests', authenticate('tenant'), asyncHandler(async (req, res) => {
  const guests = await Guest.find({ tenant: req.user._id }).sort({ createdAt: -1 }).lean();
  res.json({ success: true, guests });
}));

router.post('/tenant/guests', authenticate('tenant'), asyncHandler(async (req, res) => {
  const { guestName, guestPhone, expectedDate } = req.body;
  if (!guestName) {
    return res.status(400).json({ success: false, message: 'guestName is required' });
  }
  const { property } = await homeOf(req.user);
  const guest = await Guest.create({
    tenant: req.user._id,
    property: property?._id,
    guestName,
    guestPhone,
    expectedDate,
    accessCode: generateAccessCode(),
  });
  res.status(201).json({ success: true, guest });
}));

router.put('/tenant/guests/:id/arrived', authenticate('tenant'), asyncHandler(async (req, res) => {
  const guest = await Guest.findOneAndUpdate(
    { _id: req.params.id, tenant: req.user._id },
    { status: 'arrived', arrivedAt: new Date() },
    { new: true }
  );
  if (!guest) return res.status(404).json({ success: false, message: 'Guest not found' });
  res.json({ success: true, guest });
}));

router.delete('/tenant/guests/:id', authenticate('tenant'), asyncHandler(async (req, res) => {
  await Guest.findOneAndUpdate({ _id: req.params.id, tenant: req.user._id }, { status: 'cancelled' });
  res.json({ success: true });
}));

/* ------------------------------------------------------------------ */
/* Utilities                                                            */
/* ------------------------------------------------------------------ */

router.get('/tenant/utilities', authenticate('tenant'), asyncHandler(async (req, res) => {
  const bills = await UtilityBill.find({ tenant: req.user._id }).sort({ dueDate: -1 }).lean();
  res.json({ success: true, bills });
}));

router.get('/tenant/utilities/trends', authenticate('tenant'), asyncHandler(async (req, res) => {
  const trends = await UtilityBill.aggregate([
    { $match: { tenant: req.user._id } },
    { $group: { _id: { period: '$period', type: '$type' }, total: { $sum: '$amount' }, usage: { $sum: '$usage' } } },
    { $sort: { '_id.period': 1 } },
  ]);
  res.json({ success: true, trends });
}));

router.get('/tenant/utilities/:id', authenticate('tenant'), asyncHandler(async (req, res) => {
  const bill = isId(req.params.id) && await UtilityBill.findOne({ _id: req.params.id, tenant: req.user._id }).populate('property', 'title').lean();
  if (!bill) return res.status(404).json({ success: false, message: 'Bill not found' });
  res.json({ success: true, bill });
}));

/* ------------------------------------------------------------------ */
/* Issues                                                               */
/* ------------------------------------------------------------------ */

router.get('/tenant/issues', authenticate('tenant'), asyncHandler(async (req, res) => {
  const issues = await IssueReport.find({ tenant: req.user._id }).sort({ createdAt: -1 }).lean();
  res.json({ success: true, issues });
}));

router.post('/tenant/issues', authenticate('tenant'), asyncHandler(async (req, res) => {
  const { title, description } = req.body;
  if (!title) return res.status(400).json({ success: false, message: 'title is required' });
  const issue = await IssueReport.create({ tenant: req.user._id, property: (await homeOf(req.user)).property?._id, title, description, area: 'unit' });
  res.status(201).json({ success: true, issue });
}));

router.post('/tenant/issues/common-area', authenticate('tenant'), asyncHandler(async (req, res) => {
  const { title, description } = req.body;
  if (!title) return res.status(400).json({ success: false, message: 'title is required' });
  const issue = await IssueReport.create({ tenant: req.user._id, property: (await homeOf(req.user)).property?._id, title, description, area: 'common-area' });
  res.status(201).json({ success: true, issue });
}));

/* ------------------------------------------------------------------ */
/* Emergency                                                            */
/* ------------------------------------------------------------------ */

router.get('/tenant/emergency/contacts', authenticate('tenant'), asyncHandler(async (req, res) => {
  const { property } = await homeOf(req.user);
  if (property) await property.populate(['landlord', 'manager'].map((path) => ({ path, select: 'firstName lastName phone' })));
  const person = (role, type) => (property?.[role]?.phone ? [{ name: `${property[role].firstName} ${property[role].lastName}`, phone: `+${property[role].phone}`, type }] : []);
  res.json({
    success: true,
    contacts: [
      { name: 'Police', phone: '999', type: 'police' },
      { name: 'Fire Brigade', phone: '999', type: 'fire' },
      { name: 'Ambulance (St John)', phone: '+254 20 2210000', type: 'medical' },
      ...person('landlord', 'landlord'),
      ...person('manager', 'management'),
    ],
  });
}));

// Open emergencies in the tenant's own building, without saying who reported them.
router.get('/tenant/emergency/alerts', authenticate('tenant'), asyncHandler(async (req, res) => {
  const { property } = await homeOf(req.user);
  const found = await EmergencyReport.find({ $or: [{ tenant: req.user._id }, ...(property ? [{ property: property._id }] : [])], status: { $ne: 'resolved' } })
    .sort({ createdAt: -1 })
    .limit(20)
    .lean();
  res.json({ success: true, alerts: found.map(({ tenant, ...a }) => ({ ...a, mine: String(tenant) === String(req.user._id) })) });
}));

router.post('/tenant/emergency/report', authenticate('tenant'), asyncHandler(async (req, res) => {
  const { emergencyType, severity, description, location } = req.body;
  if (!emergencyType) {
    return res.status(400).json({ success: false, message: 'emergencyType is required' });
  }
  const { property, unit } = await homeOf(req.user);
  const report = await EmergencyReport.create({
    tenant: req.user._id,
    property: property?._id,
    emergencyType,
    severity,
    description,
    location,
  });

  // Tell the people who look after this building, and nobody else.
  if (property) {
    await notifyStaff(property, {
      type: 'tenant_issue', priority: 'urgent', title: `Emergency at ${property.title}`,
      message: [String(emergencyType).replace(/[_-]/g, ' '), unit && `house ${unit}`, location, description].filter(Boolean).join('. '),
    });
  }

  res.status(201).json({ success: true, report });
}));

/* ------------------------------------------------------------------ */
/* Lease renewal                                                        */
/* ------------------------------------------------------------------ */

router.post('/tenant/lease/renew', authenticate('tenant'), asyncHandler(async (req, res) => {
  const { requestedTermMonths, notes } = req.body;
  const { lease, property } = await homeOf(req.user);
  if (!lease) return res.status(400).json({ success: false, message: 'You have no active lease to renew' });
  if (await LeaseRenewalRequest.exists({ tenant: req.user._id, status: 'pending' })) {
    return res.status(409).json({ success: false, message: 'Your landlord already has a renewal request from you' });
  }
  const request = await LeaseRenewalRequest.create({
    tenant: req.user._id,
    lease: lease._id,
    requestedTermMonths,
    notes,
  });
  await notifyStaff(property, { type: 'tenant_issue', category: 'lease', title: `Lease renewal asked for at ${property?.title}`, message: `${req.user.firstName} would like ${request.requestedTermMonths} more months.` });
  res.status(201).json({ success: true, request });
}));

router.get('/tenant/lease/renewals', authenticate('tenant'), asyncHandler(async (req, res) => {
  const requests = await LeaseRenewalRequest.find({ tenant: req.user._id }).sort({ createdAt: -1 }).lean();
  res.json({ success: true, requests });
}));

/* ------------------------------------------------------------------ */
/* Rent payments alias                                                  */
/* ------------------------------------------------------------------ */

router.post('/rent-payments', authenticate('tenant'), asyncHandler(paymentController.payRent));

/* ------------------------------------------------------------------ */
/* Tenants collection (landlord/manager/admin)                          */
/* ------------------------------------------------------------------ */

const staffOnly = authenticate(['landlord', 'manager', 'agent', 'admin', 'super_admin']);

// What staff may change on a tenant's record. The person and the property are
// set by onboarding, never by an edit.
const TENANT_FIELDS = ['houseNumber', 'leaseStart', 'leaseEnd', 'rentAmount', 'rentDueDay', 'depositPaid', 'emergencyContact', 'status', 'notes'];
const allowed = (body) => Object.fromEntries(TENANT_FIELDS.filter((f) => body[f] !== undefined).map((f) => [f, body[f]]));
const oneOfMine = async (req) => (isId(req.params.id) ? { $and: [{ _id: req.params.id }, await byProperty(req.user)] } : { _id: null });

router.get('/tenants', staffOnly, asyncHandler(async (req, res) => {
  const { propertyId, status } = req.query;
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const query = { $and: [await byProperty(req.user), isId(propertyId) && propertyId ? { property: propertyId } : {}, status ? { status: String(status) } : {}] };
  const tenants = await Tenant.find(query)
    .populate('user', 'firstName lastName email phone')
    .populate('property', 'title address')
    .sort({ createdAt: -1 })
    .skip((page - 1) * limit)
    .limit(limit)
    .lean();
  const total = await Tenant.countDocuments(query);
  res.json({ success: true, tenants, total, page });
}));

router.get('/tenants/:id', staffOnly, asyncHandler(async (req, res) => {
  const tenant = await Tenant.findOne(await oneOfMine(req)).lean();
  if (!tenant) return res.status(404).json({ success: false, message: 'Tenant not found' });
  res.json({ success: true, tenant });
}));

router.post('/tenants', staffOnly, asyncHandler(async (req, res) => {
  const { user, property } = req.body;
  const mine = isId(property) && await Property.exists({ $and: [{ _id: property }, visibleTo(req.user)] });
  if (!mine || !isId(user)) return res.status(404).json({ success: false, message: 'Property or person not found' });
  const tenant = await Tenant.create({ ...allowed(req.body), user, property });
  res.status(201).json({ success: true, tenant });
}));

router.put('/tenants/:id', staffOnly, asyncHandler(async (req, res) => {
  const tenant = await Tenant.findOneAndUpdate(await oneOfMine(req), allowed(req.body), { new: true });
  if (!tenant) return res.status(404).json({ success: false, message: 'Tenant not found' });
  res.json({ success: true, tenant });
}));

router.delete('/tenants/:id', staffOnly, asyncHandler(async (req, res) => {
  const gone = await Tenant.findOneAndDelete(await oneOfMine(req));
  if (!gone) return res.status(404).json({ success: false, message: 'Tenant not found' });
  res.json({ success: true });
}));

/* ------------------------------------------------------------------ */
/* Reports aliases                                                      */
/* ------------------------------------------------------------------ */

// Older address for the portfolio numbers, kept for the other apps.
const report = asyncHandler(async (req, res) => {
  const data = await require('../../services/portfolio.service').summary(req.user, req.query);
  res.json({ success: true, report: { ...data, ...data.totals, totalIncome: data.totals.income, totalExpenses: data.totals.expenses, netIncome: data.totals.income - data.totals.expenses } });
});
router.get('/reports/financial', staffOnly, report);
router.get('/reports/occupancy', staffOnly, report);

/* ------------------------------------------------------------------ */
/* Admin emergency broadcast                                            */
/* ------------------------------------------------------------------ */

router.post('/admin/emergency/alert', authenticate(['admin', 'super_admin']), asyncHandler(async (req, res) => {
  const { title, message, severity = 'urgent' } = req.body;
  if (!title || !message) {
    return res.status(400).json({ success: false, message: 'title and message are required' });
  }

  const notification = await Notification.create({
    title,
    message,
    type: 'emergency_alert',
    priority: severity,
    audience: 'all',
  }).catch(() => null); // schema differences shouldn't block the broadcast

  try {
    const { broadcast } = require('../../websocket/server');
    broadcast('emergency_alert', { title, message, severity });
  } catch { /* websocket not available */ }

  res.status(201).json({ success: true, notification });
}));

module.exports = router;
