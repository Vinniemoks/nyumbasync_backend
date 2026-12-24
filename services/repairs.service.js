// Repairs, whichever door they came in by. Tenants' reports, jobs a tenant sent
// straight to a vendor, and older "issue" reports are stored in three
// collections; this reads all three and presents one shape, so the tenant, the
// landlord and the vendor are always looking at the same job.
const Maintenance = require('../models/maintenance.model');
const MaintenanceRequest = require('../models/maintenance-request.model');
const { IssueReport } = require('../models/tenant-extras.model');
const Property = require('../models/property.model');
const Vendor = require('../models/vendor.model');
const User = require('../models/user.model');
const { byProperty, homeOf, isId, seesAllProperties } = require('../utils/scope');
const { visibleTo } = require('../utils/property-access');
const { notifyUser, notifyStaff } = require('./notify.service');

const STATUSES = ['reported', 'assigned', 'in_progress', 'completed', 'cancelled'];
const CATEGORIES = Maintenance.schema.path('issueType').enumValues;
const PRIORITIES = Maintenance.schema.path('priority').enumValues;
const FROM_REQUEST = { submitted: 'reported', acknowledged: 'assigned', scheduled: 'assigned', closed: 'completed' };
const TO_REQUEST = { reported: 'submitted', assigned: 'acknowledged' };
const FROM_ISSUE = { open: 'reported', 'in-progress': 'in_progress', resolved: 'completed' };
const TO_ISSUE = { reported: 'open', assigned: 'in-progress', in_progress: 'in-progress', completed: 'resolved', cancelled: 'resolved' };

const fail = (status, message) => Object.assign(new Error(message), { status });
const nameOf = (p) => [p?.firstName, p?.lastName].filter(Boolean).join(' ') || p?.company || undefined;
const words = (s) => String(s || '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());
const history = (list, map = (s) => s) => (list || []).map((h) => ({ status: map(h.status), note: h.note || h.notes, at: h.at || h.timestamp || h.changedAt }));

const place = (doc) => ({
  propertyId: doc.property?._id || doc.property,
  property: doc.property?.title,
  propertyAddress: [doc.property?.address?.street, doc.property?.address?.area].filter(Boolean).join(', ') || undefined,
});

const fromMaintenance = (d) => ({
  id: d._id, ticketNumber: d.ticketNumber || `TKT-${String(d._id).slice(-6).toUpperCase()}`,
  title: d.title || words(d.issueType), description: d.description, category: d.issueType, priority: d.priority || 'medium', status: d.status,
  area: d.area || 'home', unit: d.unit, photos: d.photos || [], ...place(d),
  tenantId: d.reportedBy?._id || d.reportedBy, tenantName: nameOf(d.reportedBy), tenantPhone: d.reportedBy?.phone,
  vendor: d.assignedVendor?._id ? { id: d.assignedVendor._id, name: d.assignedVendor.company, phone: d.assignedVendor.contact } : null,
  cost: d.cost, statusHistory: history(d.statusHistory), rating: d.rating, feedback: d.feedback, createdAt: d.createdAt, completedAt: d.completedAt,
});
const fromRequest = (d) => ({
  id: d._id, ticketNumber: d.requestNumber, title: d.title, description: d.description, category: d.category, priority: d.priority,
  status: FROM_REQUEST[d.status] || d.status, area: 'home', unit: d.unit, photos: (d.photos || []).map((p) => p.url), ...place(d),
  tenantId: d.tenant?._id, tenantName: nameOf(d.tenant), tenantPhone: d.tenant?.phone,
  vendor: d.vendorUser?._id ? { id: d.vendorUser._id, name: nameOf(d.vendorUser), phone: d.vendorUser.phone } : null,
  cost: d.actualCost, statusHistory: history(d.statusHistory, (s) => FROM_REQUEST[s] || s), rating: d.tenantRating, feedback: d.tenantFeedback, createdAt: d.createdAt, completedAt: d.completedAt,
});
const fromIssue = (d) => ({
  id: d._id, ticketNumber: `ISS-${String(d._id).slice(-6).toUpperCase()}`, title: d.title, description: d.description, category: 'other', priority: 'medium',
  status: FROM_ISSUE[d.status] || d.status, area: d.area === 'common-area' ? 'shared' : 'home', photos: [], ...place(d),
  tenantId: d.tenant?._id, tenantName: nameOf(d.tenant), tenantPhone: d.tenant?.phone, vendor: null, statusHistory: [], createdAt: d.createdAt,
});

const PROPERTY = { path: 'property', select: 'title address landlord agent manager' };
const PERSON = 'firstName lastName phone email';
const STORES = [
  { model: Maintenance, view: fromMaintenance, populate: [PROPERTY, { path: 'reportedBy', select: PERSON }, { path: 'assignedVendor', select: 'company contact user' }] },
  { model: MaintenanceRequest, view: fromRequest, populate: [PROPERTY, { path: 'tenant', select: PERSON }, { path: 'vendorUser', select: PERSON }] },
  { model: IssueReport, view: fromIssue, populate: [PROPERTY, { path: 'tenant', select: PERSON }] },
];

// Which records this person may see, per store, in the role they are using.
const filtersFor = async (user, role) => {
  if (role === 'tenant') {
    const Contact = require('../models/contact.model');
    const contacts = await Contact.find({ $or: [{ phone: user.phone }, ...(user.email ? [{ email: user.email }] : [])] }).distinct('_id');
    return [{ reportedBy: user._id }, { tenant: { $in: contacts } }, { tenant: user._id }];
  }
  if (role === 'vendor') {
    const profiles = await Vendor.find({ user: user._id }).distinct('_id');
    return [{ assignedVendor: { $in: profiles } }, { vendorUser: user._id }, null];
  }
  const scope = await byProperty(user);
  return [scope, scope, scope];
};

const rolesOf = (user) => [...new Set([user.role, ...(user.roles || [])])];
const STAFF = ['landlord', 'agent', 'manager', 'admin', 'super_admin'];
// People may hold several roles; `as` is the portal they are in.
const roleFor = (user, as) => {
  const held = rolesOf(user);
  const role = as || user.role;
  if (!held.includes(role)) throw fail(403, 'You do not hold that role');
  return STAFF.includes(role) ? 'staff' : role;
};

exports.list = async (user, { as, status, propertyId } = {}) => {
  const filters = await filtersFor(user, roleFor(user, as));
  const lists = await Promise.all(STORES.map(({ model, view, populate }, i) => (filters[i]
    ? model.find({ $and: [filters[i], propertyId && isId(propertyId) ? { property: propertyId } : {}] }).populate(populate).sort({ createdAt: -1 }).limit(300).then((docs) => docs.map(view))
    : [])));
  return lists.flat().filter((r) => !status || r.status === status).sort((a, b) => b.createdAt - a.createdAt);
};

const locate = async (user, id, as) => {
  if (!isId(id)) throw fail(404, 'Repair not found');
  const role = roleFor(user, as);
  const filters = await filtersFor(user, role);
  for (const [i, store] of STORES.entries()) {
    // eslint-disable-next-line no-await-in-loop
    const doc = filters[i] && await store.model.findOne({ $and: [{ _id: id }, filters[i]] }).populate(store.populate);
    if (doc) return { doc, store, role };
  }
  throw fail(404, 'Repair not found');
};

exports.get = async (user, id, as) => { const { doc, store } = await locate(user, id, as); return store.view(doc); };

exports.create = async (user, body, as) => {
  const role = roleFor(user, as);
  const description = String(body.description || '').trim();
  if (!description) throw fail(400, 'Please describe the problem');
  let property;
  let unit = body.unit;
  if (role === 'tenant') {
    const home = await homeOf(user);
    if (!home.property) throw fail(400, 'You need a home on NyumbaSync before you can report a repair');
    ({ property } = home);
    unit = home.unit;
  } else if (role === 'staff') {
    property = isId(body.propertyId) && await Property.findOne({ $and: [{ _id: body.propertyId }, visibleTo(user)] });
    if (!property) throw fail(404, 'Property not found');
  } else throw fail(403, 'Only tenants and property staff can report a repair');

  const doc = await Maintenance.create({
    property: property._id, reportedBy: user._id, unit: unit || undefined,
    title: String(body.title || '').trim().slice(0, 120) || undefined, description: description.slice(0, 2000),
    issueType: CATEGORIES.includes(body.category) ? body.category : 'other', priority: PRIORITIES.includes(body.priority) ? body.priority : 'medium',
    area: body.area === 'shared' ? 'shared' : 'home', photos: Array.isArray(body.photos) ? body.photos.filter((p) => typeof p === 'string').slice(0, 6) : [],
    status: 'reported', statusHistory: [{ status: 'reported', by: user._id }],
  });
  if (role === 'tenant') {
    await notifyStaff(property, { type: 'maintenance_request', category: 'maintenance', priority: doc.priority === 'emergency' ? 'urgent' : 'medium', title: `Repair reported at ${property.title}`, message: `${unit ? `House ${unit}: ` : ''}${doc.title || words(doc.issueType)}`, actionUrl: `/repairs/${doc._id}` });
  }
  await doc.populate(STORES[0].populate);
  return fromMaintenance(doc);
};

const tenantUserId = async (doc) => {
  if (doc.reportedBy) return doc.reportedBy._id || doc.reportedBy;
  if (doc.constructor.modelName === 'IssueReport') return doc.tenant?._id;
  const owner = doc.tenant?.phone && await User.findOne({ phone: doc.tenant.phone }).select('_id');
  return owner?._id;
};

const ALLOWED = { staff: STATUSES, vendor: ['assigned', 'in_progress', 'completed'], tenant: ['cancelled'] };

exports.update = async (user, id, body, as) => {
  const { doc, store, role } = await locate(user, id, as);
  const kind = store.model.modelName;
  const current = store.view(doc).status;
  const { status, priority, vendorId, note, cost, rating, feedback } = body;

  if (status && !ALLOWED[role].includes(status)) throw fail(400, 'That status is not allowed here');
  if (role === 'tenant' && status && !['reported', 'assigned'].includes(current)) throw fail(400, 'Work has already started, so this can no longer be cancelled');

  let vendor;
  if (vendorId && role === 'staff') {
    if (kind === 'IssueReport') throw fail(400, 'This older report cannot be assigned to a vendor');
    vendor = isId(vendorId) && await Vendor.findById(vendorId);
    if (!vendor) throw fail(404, 'Vendor not found');
    if (kind === 'Maintenance') doc.assignedVendor = vendor._id;
    else if (vendor.user) doc.vendorUser = vendor.user;
    else throw fail(400, 'That vendor does not have an account yet');
  }
  const next = status || (vendor && current === 'reported' ? 'assigned' : undefined);
  if (next) {
    doc.status = kind === 'Maintenance' ? next : (kind === 'IssueReport' ? TO_ISSUE : TO_REQUEST)[next] || next;
    if (next === 'completed' && kind !== 'IssueReport') doc.completedAt = new Date();
  }
  if (priority && role === 'staff' && PRIORITIES.includes(priority) && kind !== 'IssueReport') doc.priority = priority;
  if (cost !== undefined && cost !== '' && role !== 'tenant') {
    const amount = Math.round(Number(cost));
    if (!(amount >= 0)) throw fail(400, 'The cost must be a number');
    if (kind === 'Maintenance') doc.cost = amount; else if (kind === 'MaintenanceRequest') doc.actualCost = amount;
  }
  if (rating !== undefined) {
    if (role !== 'tenant' || current !== 'completed') throw fail(400, 'You can rate a repair once it is done');
    const stars = Math.round(Number(rating));
    if (!(stars >= 1 && stars <= 5)) throw fail(400, 'Choose from 1 to 5');
    if (kind === 'Maintenance') { doc.rating = stars; doc.feedback = feedback; } else if (kind === 'MaintenanceRequest') { doc.tenantRating = stars; doc.tenantFeedback = feedback; }
  }
  if ((next || note) && kind !== 'IssueReport') {
    const entry = { status: doc.status, by: user._id, changedBy: user._id, note: note || undefined, notes: note || undefined };
    doc.statusHistory.push(entry);
  }
  await doc.save();
  await doc.populate(store.populate);
  const view = store.view(doc);

  const what = view.title;
  const say = { type: 'maintenance_update', category: 'maintenance', title: `${what}: ${words(view.status).toLowerCase()}`, message: note || `At ${view.property}`, actionUrl: `/repairs/${view.id}` };
  if (next || note) {
    if (role !== 'tenant') await notifyUser(await tenantUserId(doc), { ...say, role: 'tenant' });
    if (role !== 'staff') await notifyStaff(doc.property, say);
  }
  if (vendor?.user) await notifyUser(vendor.user, { role: 'vendor', type: 'work_order_assigned', category: 'maintenance', title: `New job: ${what}`, message: `At ${view.property}`, actionUrl: `/repairs/${view.id}` });
  return view;
};

exports.CATEGORIES = CATEGORIES;
exports.seesAll = seesAllProperties;
