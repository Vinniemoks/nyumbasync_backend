// Whose data is it? Everything a landlord, agent or manager lists hangs off the
// properties they may see; everything a tenant lists hangs off their home.
const mongoose = require('mongoose');
const Property = require('../models/property.model');
const Lease = require('../models/lease.model');
const Tenant = require('../models/tenant.model');
const { visibleTo, seesAllProperties } = require('./property-access');

const same = (a, b) => !!a && !!b && String(a._id || a) === String(b._id || b);

const propertyIdsFor = (user) => Property.find(visibleTo(user)).distinct('_id');

// Mongo filter on a document's property field. {} for people who see everything.
const byProperty = async (user, field = 'property') =>
  (seesAllProperties(user) ? {} : { [field]: { $in: await propertyIdsFor(user) } });

// The tenant's lease (active, or signed and about to start), property and unit;
// every part may be missing.
const homeOf = async (user) => {
  const userId = user._id || user;
  const signed = { tenant: userId, 'signatures.tenant.signedAt': { $exists: true } };
  let lease = await Lease.findOne({ tenant: userId, status: 'active' }).sort({ startDate: -1 });
  if (!lease) {
    await require('../services/lease-units.service').startDueLeases({ tenant: userId });
    lease = await Lease.findOne({ $or: [{ tenant: userId, status: 'active' }, { ...signed, status: 'pending' }] }).sort({ startDate: 1 });
  }
  const record = lease ? null : await Tenant.findOne({ user: userId, status: { $in: ['active', 'pending'] } });
  const property = await Property.findOne(lease || record
    ? { _id: (lease || record).property }
    : { $or: [{ 'houses.tenant': userId }, { 'currentTenant.tenantId': userId }] });
  const house = property?.houses?.find((h) => same(h.tenant, userId) || (lease?.unit && h.houseNumber === lease.unit));
  return { lease, property, unit: lease?.unit || record?.houseNumber || house?.houseNumber || null };
};

const isId = (id) => mongoose.isValidObjectId(id);

module.exports = { propertyIdsFor, byProperty, homeOf, same, isId, seesAllProperties };
