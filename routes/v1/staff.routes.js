/**
 * The shared side of the building: what landlords, agents and managers see of
 * what their tenants do, and the repairs everyone works on together. Every list
 * is limited to the properties the signed-in person may see.
 */
const express = require('express');
const asyncHandler = require('express-async-handler');
const { authenticate, authMiddleware } = require('../../middlewares/auth.middleware');
const repairs = require('../../services/repairs.service');
const portfolio = require('../../services/portfolio.service');
const photos = require('../../services/photo.service');
const { releaseUnit, startDueLeases } = require('../../services/lease-units.service');
const { notifyUser } = require('../../services/notify.service');
const { visibleTo } = require('../../utils/property-access');
const { isLate } = require('../../utils/due');
const { byProperty, propertyIdsFor, homeOf, isId, same } = require('../../utils/scope');
const Property = require('../../models/property.model');
const Lease = require('../../models/lease.model');
const Payment = require('../../models/payment.model');
const Invoice = require('../../models/invoice.model');
const Tenant = require('../../models/tenant.model');
const User = require('../../models/user.model');
const Vendor = require('../../models/vendor.model');
const PropertyInterest = require('../../models/property-interest.model');
const MoveOutRequest = require('../../models/move-out-request.model');
const DepositRefund = require('../../models/deposit-refund.model');
const { Announcement, UtilityBill, EmergencyReport, LeaseRenewalRequest } = require('../../models/tenant-extras.model');

const router = express.Router();
const anyone = authMiddleware;
const staff = authenticate(['landlord', 'manager', 'agent', 'admin', 'super_admin']);
const bad = (res, status, message) => res.status(status).json({ success: false, message, error: message });
const answer = (work) => asyncHandler(async (req, res) => {
  try {
    await work(req, res);
  } catch (error) {
    if (!error.status) throw error;
    bad(res, error.status, error.message);
  }
});

/* ---- Photos of homes and repairs ---- */
router.post('/photos', anyone, photos.accept, asyncHandler(async (req, res) => {
  if (!req.files?.length) return bad(res, 400, 'Choose a photo first');
  try {
    return res.status(201).json({ success: true, photos: await photos.keep(req.files, `${req.protocol}://${req.get('host')}`) });
  } catch {
    return bad(res, 400, 'One of those files is not a photo we can read. Try JPG, PNG or WebP.');
  }
}));

/* ---- Repairs: one list for tenants, staff and vendors ---- */
router.get('/repairs', anyone, answer(async (req, res) => {
  res.json({ success: true, repairs: await repairs.list(req.user, req.query) });
}));
router.post('/repairs', anyone, answer(async (req, res) => {
  res.status(201).json({ success: true, repair: await repairs.create(req.user, req.body, req.query.as) });
}));
router.get('/repairs/:id', anyone, answer(async (req, res) => {
  res.json({ success: true, repair: await repairs.get(req.user, req.params.id, req.query.as) });
}));
router.put('/repairs/:id', anyone, answer(async (req, res) => {
  res.json({ success: true, repair: await repairs.update(req.user, req.params.id, req.body, req.query.as) });
}));
router.get('/vendor-directory', staff, asyncHandler(async (req, res) => {
  const vendors = await Vendor.find(req.query.service ? { services: req.query.service } : {}).sort({ rating: -1, company: 1 }).limit(200).lean();
  res.json({ success: true, vendors: vendors.map((v) => ({ id: v._id, name: v.company, phone: v.contact, email: v.email, services: v.services || [], rating: v.rating || null, areas: v.subcounties || [], hasAccount: !!v.user })) });
}));

/* ---- Numbers ---- */
router.get('/portfolio/summary', staff, asyncHandler(async (req, res) => {
  res.json({ success: true, ...(await portfolio.summary(req.user, req.query)) });
}));

/* ---- Rent received ---- */
router.get('/rent-payments', anyone, asyncHandler(async (req, res) => {
  const asTenant = req.query.as === 'tenant' || req.user.role === 'tenant';
  const query = asTenant ? { tenant: req.user._id } : await byProperty(req.user);
  if (!asTenant && !['landlord', 'manager', 'agent', 'admin', 'super_admin'].includes(req.user.role)) return bad(res, 403, 'Access denied');
  const payments = await Payment.find(query)
    .populate('property', 'title address').populate('tenant', 'firstName lastName phone')
    .sort({ paymentDate: -1 }).limit(Math.min(Number(req.query.limit) || 200, 500));
  res.json(payments);
}));

/* ---- Tenants, with their home, lease and what they owe ---- */
router.get('/residents', staff, asyncHandler(async (req, res) => {
  const scope = await byProperty(req.user);
  await startDueLeases(scope);
  const [records, leases] = await Promise.all([
    Tenant.find(scope).populate('user', 'firstName lastName email phone').populate('property', 'title address').lean(),
    Lease.find({ ...scope, $or: [{ status: 'active' }, { status: 'pending', 'signatures.tenant.signedAt': { $exists: true } }] }).populate('tenant', 'firstName lastName email phone').populate('property', 'title address').lean(),
  ]);
  const people = new Map();
  for (const l of leases) {
    if (l.tenant) people.set(String(l.tenant._id), { id: l.tenant._id, ...l.tenant, propertyId: l.property?._id, property: l.property?.title, unit: l.unit, rent: l.terms?.rentAmount, leaseId: l._id, leaseStart: l.startDate, leaseEnd: l.endDate, status: l.status });
  }
  for (const t of records) {
    if (!t.user) continue;
    const known = people.get(String(t.user._id));
    if (known) { known.unit = known.unit || t.houseNumber; known.recordId = t._id; } else people.set(String(t.user._id), { id: t.user._id, ...t.user, recordId: t._id, propertyId: t.property?._id, property: t.property?.title, unit: t.houseNumber, rent: t.rentAmount, leaseStart: t.leaseStart, leaseEnd: t.leaseEnd, status: t.status });
  }
  const owed = await Invoice.find({ tenant: { $in: [...people.keys()] }, ...scope, status: { $in: ['issued', 'sent', 'partially_paid', 'overdue'] } }).select('tenant total amountPaid dueDate');
  for (const i of owed) {
    const p = people.get(String(i.tenant));
    p.balance = (p.balance || 0) + Math.max(0, i.total - i.amountPaid);
    if (isLate(i.dueDate)) p.overdue = true;
  }
  res.json({ success: true, residents: [...people.values()].map((p) => ({ balance: 0, overdue: false, ...p })) });
}));

/* ---- Requests waiting for an answer ---- */
const PERSON = 'firstName lastName phone email';
const KINDS = {
  enquiry: { model: PropertyInterest, statuses: ['contacted', 'viewing_scheduled', 'approved', 'rejected'], open: ['pending', 'contacted', 'viewing_scheduled'], title: 'Your enquiry' },
  renewal: { model: LeaseRenewalRequest, statuses: ['approved', 'declined'], open: ['pending'], title: 'Your lease renewal' },
  moveout: { model: MoveOutRequest, statuses: ['approved', 'rejected', 'inspection_scheduled', 'inspection_completed', 'completed'], open: ['pending', 'approved', 'inspection_scheduled', 'inspection_completed'], title: 'Your move-out' },
  deposit: { model: DepositRefund, statuses: ['inspection', 'approved', 'rejected', 'processing', 'paid'], open: ['submitted', 'inspection', 'approved', 'processing'], title: 'Your deposit refund' },
  emergency: { model: EmergencyReport, statuses: ['responding', 'resolved'], open: ['reported', 'responding'], title: 'Your emergency report' },
};
const requestView = (kind, d) => ({
  kind, id: d._id, status: d.status, open: KINDS[kind].open.includes(d.status), createdAt: d.createdAt,
  propertyId: d.property?._id || d.lease?.property?._id, property: d.property?.title || d.lease?.property?.title, unit: d.unit || d.lease?.unit,
  person: d.tenant ? { id: d.tenant._id, name: [d.tenant.firstName, d.tenant.lastName].filter(Boolean).join(' '), phone: d.tenant.phone, email: d.tenant.email } : null,
  note: d.message || d.notes || d.reason || d.description, answer: d.answer || d.rejectionReason,
  date: d.preferredMoveInDate || d.moveOutDate, inspection: d.inspectionScheduled?.date ? { date: d.inspectionScheduled.date, time: d.inspectionScheduled.time } : undefined,
  amount: d.refundAmount, deposit: d.depositAmount, deductions: d.deductions, payTo: d.bankDetails?.accountNumber ? { bank: d.bankDetails.bankName, account: d.bankDetails.accountNumber, name: d.bankDetails.accountName } : undefined,
  term: d.requestedTermMonths, type: d.emergencyType, severity: d.severity, location: d.location,
});
const requestFilter = async (user, kind) => {
  const scope = await byProperty(user);
  if (kind !== 'renewal' || !scope.property) return scope;
  return { lease: { $in: await Lease.find(scope).distinct('_id') } };
};
const fill = (query, kind) => query.populate('tenant', PERSON).populate(kind === 'renewal' ? { path: 'lease', select: 'unit property endDate', populate: { path: 'property', select: 'title' } } : { path: 'property', select: 'title landlord agent manager' });

router.get('/requests', staff, asyncHandler(async (req, res) => {
  const lists = await Promise.all(Object.entries(KINDS).map(async ([kind, { model }]) =>
    (await fill(model.find(await requestFilter(req.user, kind)), kind).sort({ createdAt: -1 }).limit(100)).map((d) => requestView(kind, d))));
  const requests = lists.flat().sort((a, b) => b.open - a.open || b.createdAt - a.createdAt);
  res.json({ success: true, requests, open: requests.filter((r) => r.open).length });
}));

router.put('/requests/:kind/:id', staff, answer(async (req, res) => {
  const { kind, id } = req.params;
  const spec = Object.hasOwn(KINDS, kind) && KINDS[kind];
  const { status, note, inspectionDate, inspectionTime, deductions, reference } = req.body;
  if (!spec || !isId(id)) return bad(res, 404, 'Request not found');
  if (!spec.statuses.includes(status)) return bad(res, 400, 'That answer is not possible here');
  const doc = await fill(spec.model.findOne({ $and: [{ _id: id }, await requestFilter(req.user, kind)] }), kind);
  if (!doc) return bad(res, 404, 'Request not found');
  if (!spec.open.includes(doc.status)) return bad(res, 409, 'This request has already been closed');

  if (kind === 'moveout' && status === 'inspection_scheduled') {
    if (!inspectionDate || Number.isNaN(Date.parse(inspectionDate))) return bad(res, 400, 'Choose a date for the inspection');
    doc.inspectionScheduled = { date: new Date(inspectionDate), time: inspectionTime, inspector: req.user._id };
  }
  if (kind === 'deposit') {
    if (Array.isArray(deductions)) {
      const clean = deductions.map((d) => ({ description: String(d.description || '').trim(), amount: Math.round(Number(d.amount)), category: 'other' }));
      if (clean.some((d) => !d.description || !(d.amount > 0))) return bad(res, 400, 'Each deduction needs a reason and an amount');
      if (clean.reduce((n, d) => n + d.amount, 0) > doc.depositAmount) return bad(res, 400, 'The deductions are more than the deposit');
      doc.deductions = clean;
    }
    const stage = { inspection: 'inspection', approved: 'approved', paid: 'paid' }[status];
    if (stage && !doc.stages.some((s) => s.stage === stage)) doc.stages.push({ stage, completed: true, timestamp: new Date(), completedBy: req.user._id });
    if (status === 'paid') { doc.paidAt = new Date(); doc.processedBy = req.user._id; doc.paymentDetails = { reference, transactionDate: new Date() }; }
  }
  // Two answers change the lease itself: a renewal makes it longer, a finished
  // move-out ends it and frees the unit.
  if (kind === 'renewal' && status === 'approved') {
    const lease = await Lease.findById(doc.lease);
    if (!lease || lease.status !== 'active') return bad(res, 409, 'That lease has already ended');
    const end = new Date(lease.endDate);
    end.setMonth(end.getMonth() + (doc.requestedTermMonths || 12));
    lease.endDate = end;
    await lease.save();
  }
  if (kind === 'moveout' && status === 'completed') {
    const lease = await Lease.findById(doc.lease);
    if (lease && lease.status === 'active') {
      lease.status = 'terminated';
      lease.termination = { initiatedBy: 'tenant', reason: doc.reason || 'Moved out', noticeDate: doc.createdAt, effectiveDate: new Date(), penaltyAmount: 0 };
      await lease.save();
      await releaseUnit(lease);
    }
  }
  doc.status = status;
  if (note) { if (['rejected'].includes(status) && kind !== 'enquiry') doc.rejectionReason = note; else if (kind === 'renewal' || kind === 'enquiry' || kind === 'emergency') doc.answer = note; }
  if (Array.isArray(doc.statusHistory)) doc.statusHistory.push({ status, note, updatedBy: req.user._id });
  await doc.save();
  const said = status.replace(/_/g, ' ');
  await notifyUser(doc.tenant, { role: 'tenant', type: 'system_alert', category: 'lease', title: `${spec.title}: ${said}`, message: note || `${spec.title} at ${requestView(kind, doc).property || 'your home'} is now marked ${said}.` });
  res.json({ success: true, request: requestView(kind, doc) });
}));

/* ---- Notices to tenants ---- */
router.get('/notices', staff, asyncHandler(async (req, res) => {
  const scope = await byProperty(req.user);
  const notices = await Announcement.find(scope).populate('property', 'title').populate('postedBy', 'firstName lastName').sort({ createdAt: -1 }).limit(100).lean();
  res.json({ success: true, notices: notices.map(({ readBy, ...n }) => ({ ...n, reads: readBy?.length || 0 })) });
}));
router.post('/notices', staff, answer(async (req, res) => {
  const { title, message, propertyId, priority } = req.body;
  if (!String(title || '').trim() || !String(message || '').trim()) return bad(res, 400, 'A notice needs a title and a message');
  const ids = propertyId ? [propertyId] : await propertyIdsFor(req.user);
  if (!ids.every(isId)) return bad(res, 404, 'Property not found');
  const properties = await Property.find({ $and: [{ _id: { $in: ids } }, visibleTo(req.user)] }).select('title');
  if (!properties.length) return bad(res, 404, 'Property not found');
  const notices = await Announcement.insertMany(properties.map((p) => ({ title, message, priority: ['low', 'medium', 'high', 'urgent'].includes(priority) ? priority : 'medium', property: p._id, postedBy: req.user._id })));
  const tenants = await Lease.find({ property: { $in: properties.map((p) => p._id) }, status: 'active' }).distinct('tenant');
  await Promise.all(tenants.map((t) => notifyUser(t, { role: 'tenant', category: 'communication', priority: priority === 'urgent' ? 'urgent' : 'medium', title, message, actionUrl: '/tenant-dashboard/community' })));
  res.status(201).json({ success: true, notices, told: tenants.length });
}));
router.delete('/notices/:id', staff, answer(async (req, res) => {
  const gone = isId(req.params.id) && await Announcement.findOneAndDelete({ $and: [{ _id: req.params.id }, await byProperty(req.user)] });
  if (!gone) return bad(res, 404, 'Notice not found');
  res.json({ success: true });
}));

/* ---- Water, power and other bills passed on to tenants ---- */
router.get('/utility-bills', staff, asyncHandler(async (req, res) => {
  const bills = await UtilityBill.find(await byProperty(req.user)).populate('tenant', PERSON).populate('property', 'title').sort({ dueDate: -1 }).limit(300).lean();
  res.json({ success: true, bills });
}));
router.post('/utility-bills', staff, answer(async (req, res) => {
  const { tenantId, type, amount, period, usage, unit, dueDate } = req.body;
  const lease = isId(tenantId) && await Lease.findOne({ $and: [{ tenant: tenantId, status: 'active' }, await byProperty(req.user)] });
  if (!lease) return bad(res, 404, 'That tenant has no active lease with you');
  if (!UtilityBill.schema.path('type').enumValues.includes(type)) return bad(res, 400, 'Choose what the bill is for');
  if (!(Number(amount) > 0)) return bad(res, 400, 'Enter an amount above zero');
  const bill = await UtilityBill.create({ tenant: tenantId, property: lease.property, type, amount: Math.round(Number(amount)), period, usage: usage || undefined, unit, dueDate: dueDate || undefined });
  await notifyUser(tenantId, { role: 'tenant', category: 'payment', title: `New ${type} bill: KSh ${bill.amount.toLocaleString('en-KE')}`, actionUrl: `/tenant-dashboard/utilities/${bill._id}` });
  res.status(201).json({ success: true, bill });
}));
router.put('/utility-bills/:id', staff, answer(async (req, res) => {
  const { status } = req.body;
  if (!['due', 'paid'].includes(status)) return bad(res, 400, 'Mark the bill as due or paid');
  const bill = isId(req.params.id) && await UtilityBill.findOneAndUpdate({ $and: [{ _id: req.params.id }, await byProperty(req.user)] }, { status }, { new: true });
  if (!bill) return bad(res, 404, 'Bill not found');
  if (status === 'paid') await notifyUser(bill.tenant, { role: 'tenant', category: 'payment', title: `Your ${bill.type} bill is marked as paid` });
  res.json({ success: true, bill });
}));

/* ---- Who can this person write to? ---- */
router.get('/people-to-message', anyone, asyncHandler(async (req, res) => {
  const held = [...new Set([req.user.role, ...(req.user.roles || [])])];
  const found = new Map();
  const add = (person, about) => { if (person?._id && !same(person, req.user) && !found.has(String(person._id))) found.set(String(person._id), { id: person._id, name: [person.firstName, person.lastName].filter(Boolean).join(' '), role: person.role, about }); };
  const FIELDS = 'firstName lastName role';
  if (held.includes('tenant')) {
    const { property } = await homeOf(req.user);
    if (property) { await property.populate(['landlord', 'agent', 'manager'].map((path) => ({ path, select: FIELDS }))); for (const r of ['landlord', 'manager', 'agent']) add(property[r], property.title); }
  }
  if (held.some((r) => ['landlord', 'manager', 'agent', 'admin', 'super_admin'].includes(r))) {
    const leases = await Lease.find({ ...(await byProperty(req.user)), status: 'active' }).populate('tenant', FIELDS).populate({ path: 'property', select: 'title landlord agent manager', populate: ['landlord', 'agent', 'manager'].map((path) => ({ path, select: FIELDS })) }).limit(500);
    for (const l of leases) { add(l.tenant, [l.property?.title, l.unit].filter(Boolean).join(', ')); for (const r of ['landlord', 'manager', 'agent']) add(l.property?.[r], l.property?.title); }
  }
  const role = held.includes('vendor') ? 'vendor' : null;
  if (role) {
    const jobs = await repairs.list(req.user, { as: 'vendor' });
    const homes = await Property.find({ _id: { $in: jobs.map((j) => j.propertyId).filter(Boolean) } }).select('title landlord').populate('landlord', FIELDS);
    for (const h of homes) add(h.landlord, h.title);
  }
  const vendorUsers = held.some((r) => ['landlord', 'manager', 'agent'].includes(r))
    ? await repairs.list(req.user, {}).then((list) => Vendor.find({ _id: { $in: list.map((r) => r.vendor?.id).filter(Boolean) } }).select('user company')).catch(() => []) : [];
  const accounts = await User.find({ _id: { $in: vendorUsers.map((v) => v.user).filter(Boolean) } }).select(FIELDS);
  for (const a of accounts) add(a, vendorUsers.find((v) => same(v.user, a))?.company);
  res.json({ success: true, people: [...found.values()] });
}));

module.exports = router;
