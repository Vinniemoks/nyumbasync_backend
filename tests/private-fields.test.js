// What one person may learn about another from a shared record.
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../server').app;
const User = require('../models/user.model');
const { makeUser, makeProperty, makeLease } = require('./helpers/factories');

let db, landlord, tenant, neighbour, lease;
beforeAll(async () => {
  db = await MongoMemoryServer.create(); await mongoose.connect(db.getUri());
  [landlord, tenant, neighbour] = [await makeUser('landlord'), await makeUser('tenant'), await makeUser('tenant')];
  for (const [n, p] of [landlord, tenant].entries()) {
    await User.updateOne({ _id: p.user._id }, { $set: {
      idNumber: `1234567${n}`, kraPin: `A00123456${n}Z`, loginIps: ['41.90.1.1'], knownIps: [{ ip: '41.90.1.1' }], verificationCode: 'hash', passwordResetToken: `hash${n}`,
      activationToken: `act${n}`, biometricChallenge: 'c', lockedUntil: new Date(), biometricCredentials: [{ credentialId: 'x', publicKey: 'y' }],
    } });
  }
  const home = await makeProperty(landlord.user._id, { houses: [
    { houseNumber: 'A1', number: 'A1', rent: 30000, status: 'occupied', tenant: tenant.user._id }, { houseNumber: 'A2', number: 'A2', rent: 30000, status: 'occupied', tenant: neighbour.user._id }] });
  lease = await makeLease(tenant.user._id, home._id, landlord.user._id);
});
afterAll(async () => { await mongoose.disconnect(); await db.stop(); });

const SECRET = /loginIps|knownIps|41\.90|verificationCode|passwordReset|activationToken|biometricC|lockedUntil|loginAttempts|idNumber|1234567|kraPin|A00123456/;
const read = (who, url) => request(app).get(`/api${url}`).set('Authorization', `Bearer ${who.token}`);

describe('a lease seen by either side', () => {
  it.each([['tenant', () => tenant], ['landlord', () => landlord]])('shows the %s names and contacts, never account details', async (_, who) => {
    for (const url of ['/leases', `/leases/${lease._id}`]) {
      const res = await read(who(), url);
      expect(res.status).toBe(200);
      const text = JSON.stringify(res.body);
      expect(text).toContain(landlord.user.firstName);
      expect(text).not.toMatch(SECRET);
    }
  });

  it('shows a tenant their own unit and not who lives next door', async () => {
    const { body: [mine] } = await read(tenant, '/leases');
    expect(mine.property.houses.map((h) => h.houseNumber)).toEqual(['A1']);
    expect(JSON.stringify(mine)).not.toContain(String(neighbour.user._id));
    const { body: [theirs] } = await read(landlord, '/leases');
    expect(theirs.property.houses).toHaveLength(2);
  });
});

it('keeps the private fields on the record for the server itself', async () => {
  const user = await User.findById(tenant.user._id);
  expect(user.loginIps).toHaveLength(1);
  expect(JSON.stringify(user)).not.toMatch(/loginIps|passwordReset|verificationCode/);
  expect(user.toJSON().idNumber).toBe('12345671');
});
