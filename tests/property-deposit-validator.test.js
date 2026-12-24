const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const Property = require('../models/property.model');
const User = require('../models/user.model');
const { makeUser, makeProperty } = require('./helpers/factories');

let mongoServer, property;
const update = (id, set) => Property.findByIdAndUpdate(id, { $set: set }, { new: true, runValidators: true });

describe('Property deposit validator', () => {
  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
  });
  afterAll(async () => { await mongoose.disconnect(); await mongoServer.stop(); });
  beforeEach(async () => {
    await Promise.all([User.deleteMany({}), Property.deleteMany({})]);
    const { user } = await makeUser('landlord');
    property = await makeProperty(user._id);
  });

  it('a partial update of the deposit no longer crashes', async () => {
    const p = await update(property._id, { deposit: 1000 });
    expect(p.deposit).toBe(1000);
  });

  it('still enforces 3x rent when the update carries the rent', async () => {
    await expect(update(property._id, { 'rent.amount': 10000, deposit: 40000 })).rejects.toThrow(/3 months rent/);
    const p = await update(property._id, { 'rent.amount': 10000, deposit: 30000 });
    expect(p.deposit).toBe(30000);
  });

  it('still enforces 3x rent on save', async () => {
    property.deposit = property.rent.amount * 3 + 1;
    await expect(property.save()).rejects.toThrow(/3 months rent/);
  });
});
