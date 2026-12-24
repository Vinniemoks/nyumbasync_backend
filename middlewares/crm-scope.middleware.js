// Contacts and deals belong to the person who works them. Managers and admins
// see everything; a landlord or agent sees the contacts assigned to them, the
// deals they opened, and deals on their own properties (with those contacts).
const asyncHandler = require('express-async-handler');
const Contact = require('../models/contact.model');
const Transaction = require('../models/transaction.model');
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

module.exports = {
  scopeDeals: scoped(dealScope),
  scopeContacts: scoped(contactScope),
  ownDeal: mustOwn(Transaction, dealScope, 'Deal'),
  ownContact: mustOwn(Contact, contactScope, 'Contact'),
};
