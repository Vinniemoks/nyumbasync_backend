// Contacts and deals belong to the person who works them. Managers and admins
// see everything; a landlord or agent sees the contacts assigned to them, the
// deals they opened, and deals on their own properties (with those contacts).
const asyncHandler = require('express-async-handler');
const Contact = require('../models/contact.model');
const Transaction = require('../models/transaction.model');
const Property = require('../models/property.model');
const { propertyIdsFor, seesAllProperties, isId } = require('../utils/scope');

const dealScope = async (user) => (seesAllProperties(user)
  ? {}
  : { $and: [{ $or: [{ user: user._id }, { property: { $in: await propertyIdsFor(user) } }] }] });

const contactScope = async (user) => (seesAllProperties(user)
  ? {}
  : { $and: [{ $or: [{ assignedTo: user._id }, { _id: { $in: await Transaction.find(await dealScope(user)).distinct('contacts.contact') } }] }] });

const scoped = (scopeOf) => asyncHandler(async (req, res, next) => { req.scope = await scopeOf(req.user); next(); });

// For router.param('id'): someone else's record looks the same as a missing one.
const mustOwn = (Model, scopeOf, label) => async (req, res, next, id) => {
  try {
    const found = isId(id) && await Model.exists({ $and: [{ _id: id }, await scopeOf(req.user)] });
    if (!found) return res.status(404).json({ success: false, error: `${label} not found` });
    return next();
  } catch (error) {
    return next(error);
  }
};

// A deal may only name a home the person looks after or one that is openly
// listed, and only contacts they can already see. Otherwise naming someone
// else's record would be a way to read it.
const mayLink = asyncHandler(async (req, res, next) => {
  const { property, contacts, contactId } = req.body || {};
  if (property) {
    const id = String(property._id || property);
    const mine = isId(id) && (seesAllProperties(req.user) || (await propertyIdsFor(req.user)).some((p) => String(p) === id));
    if (!mine && !(isId(id) && await Property.exists({ _id: id, 'listing.isListed': { $ne: false }, status: 'available' }))) {
      return res.status(400).json({ success: false, error: 'Choose a property you look after, or one that is listed' });
    }
  }
  const ids = [...(Array.isArray(contacts) ? contacts.map((c) => c?.contact?._id || c?.contact) : []), contactId].filter(Boolean).map(String);
  if (ids.length) {
    const seen = ids.every(isId) ? await Contact.countDocuments({ $and: [{ _id: { $in: ids } }, await contactScope(req.user)] }) : -1;
    if (seen !== new Set(ids).size) return res.status(400).json({ success: false, error: 'Choose people from your own contacts' });
  }
  return next();
});

module.exports = {
  mayLink,
  scopeDeals: scoped(dealScope),
  scopeContacts: scoped(contactScope),
  ownDeal: mustOwn(Transaction, dealScope, 'Deal'),
  ownContact: mustOwn(Contact, contactScope, 'Contact'),
};
