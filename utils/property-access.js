// Who may read a property, and how much of it.
//  - managers and admins: every property (only an admin can create managers)
//  - landlords and agents: properties they own or are assigned to
//  - tenants: their own home, without other tenants' details
//  - everyone else: listed, available properties, public fields only
const Lease = require('../models/lease.model');
const Tenant = require('../models/tenant.model');

const SEE_ALL = ['manager', 'admin', 'super_admin'];
const PARTIES = ['landlord', 'agent', 'manager'];

// The apps switch portals without telling the server, so every role held counts.
const seesAllProperties = (user) =>
  [user.role, ...(user.roles || [])].some((r) => SEE_ALL.includes(r));

const same = (ref, user) => !!ref && String(ref._id || ref) === String(user._id);

// Mongo filter for the properties a signed-in user may list.
const visibleTo = (user) =>
  (seesAllProperties(user) ? {} : { $or: PARTIES.map((field) => ({ [field]: user._id })) });

const canViewProperty = (user, property) =>
  !!user && (seesAllProperties(user) || PARTIES.some((field) => same(property[field], user)));

const isTenantOf = async (user, property) => {
  if (!user) return false;
  if (same(property.currentTenant?.tenantId, user)) return true;
  if ((property.houses || []).some((h) => same(h.tenant, user))) return true;
  if (await Lease.exists({ property: property._id, tenant: user._id, status: 'active' })) return true;
  return !!(await Tenant.exists({ property: property._id, user: user._id, status: { $in: ['active', 'pending'] } }));
};

// An allowlist, so a field added to the model stays private until listed here.
const PUBLIC_FIELDS = [
  '_id', 'id', 'title', 'description', 'type', 'bedrooms', 'bathrooms', 'squareFootage', 'floors',
  'address', 'fullAddress', 'coordinates', 'subcounty',
  'rent', 'formattedRent', 'rentDisplay', 'deposit', 'depositAmount', 'serviceCharge', 'totalMonthlyCost', 'utilities',
  'amenities', 'furnished', 'petFriendly', 'internet', 'powerBackup', 'waterSource',
  'images', 'primaryImage', 'status', 'isAvailable', 'featured', 'verified', 'views',
  'listingDate', 'createdAt', 'updatedAt',
];
const UNIT_FIELDS = ['_id', 'houseNumber', 'number', 'floor', 'unitType', 'rent', 'status'];

const pick = (source, fields) =>
  Object.fromEntries(fields.filter((f) => source[f] !== undefined).map((f) => [f, source[f]]));

const publicView = (property) => {
  const p = property.toJSON();
  return {
    ...pick(p, PUBLIC_FIELDS),
    listing: pick(p.listing || {}, ['isListed', 'listPrice', 'listDate']),
    houses: (p.houses || []).map((h) => pick(h, UNIT_FIELDS)),
    landlord: pick(p.landlord || {}, ['firstName', 'lastName', 'fullName']),
  };
};

// A tenant also gets their landlord's contact details, and only their own unit.
const tenantView = (property, user) => {
  const p = property.toJSON();
  return {
    ...publicView(property),
    landlord: pick(p.landlord || {}, ['_id', 'firstName', 'lastName', 'fullName', 'email', 'phone']),
    houses: (p.houses || []).filter((h) => same(h.tenant, user)).map((h) => pick(h, UNIT_FIELDS)),
  };
};

module.exports = { visibleTo, canViewProperty, seesAllProperties, isTenantOf, publicView, tenantView };
