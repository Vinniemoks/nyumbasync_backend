// Property reads: nothing private without a login, and signed-in users only
// see the properties they are entitled to.
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../server').app;
const { makeUser, makeProperty, makeLease } = require('./helpers/factories');

const V2 = '/api/v2/properties';
const PRIVATE_KEYS = ['currentTenant', 'relatedContacts', 'transactionHistory', 'documents', 'history', 'agent', 'manager', 'tenant', 'lastPayment', 'lockboxCode', 'showingInstructions', 'email', 'phone'];

const keysIn = (value, found = new Set()) => {
  if (Array.isArray(value)) value.forEach((v) => keysIn(v, found));
  else if (value && typeof value === 'object') {
    Object.entries(value).forEach(([k, v]) => { found.add(k); keysIn(v, found); });
  }
  return found;
};
const expectNothingPrivate = (body) => {
  const keys = keysIn(body);
  expect(PRIVATE_KEYS.filter((k) => keys.has(k))).toEqual([]);
};

let mongoServer, owner, other, agent, manager, admin, tenant, neighbour, home, unlisted;
const get = (path, who) => {
  const r = request(app).get(path);
  return who ? r.set('Authorization', `Bearer ${who.token}`) : r;
};
const titles = (res) => res.body.data.map((p) => p.title).sort();

describe('Property read access', () => {
  beforeAll(async () => {
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());
    // These tests only read, so they share one set of accounts and properties.
    owner = await makeUser('landlord', { firstName: 'Wanjiru', lastName: 'Kamau' });
    [other, agent, manager, admin, tenant, neighbour] = await Promise.all(
      ['landlord', 'agent', 'manager', 'admin', 'tenant', 'tenant'].map((r) => makeUser(r)));
    home = await makeProperty(owner.user._id, {
      title: 'Listed block',
      agent: agent.user._id,
      listing: { isListed: true, lockboxCode: '4821', showingInstructions: 'Key under the mat' },
      houses: [
        { houseNumber: 'A1', number: 'A1', status: 'occupied', tenant: tenant.user._id, rent: 20000 },
        { houseNumber: 'A2', number: 'A2', status: 'occupied', tenant: neighbour.user._id, rent: 21000 },
        { houseNumber: 'A3', number: 'A3', status: 'available', rent: 22000 },
      ],
    });
    unlisted = await makeProperty(owner.user._id, { title: 'Unlisted house', listing: { isListed: false } });
  });
  afterAll(async () => { await mongoose.disconnect(); await mongoServer.stop(); });

  describe('without a login', () => {
    it.each([
      ['the list', () => V2],
      ['one property', () => `${V2}/${home._id}`],
      ['a landlord\'s properties', () => `${V2}/by-landlord/${owner.user._id}`],
    ])('%s is refused', async (_, path) => {
      const res = await get(path());
      expect(res.status).toBe(401);
      expect(res.body.data).toBeUndefined();
    });

    it.each([
      ['v2 public list', () => `${V2}/public`, 'data'],
      ['v2 available list', () => `${V2}/available`, 'data'],
      ['v1 list', () => '/api/v1/properties', 'properties'],
      ['v1 available list', () => '/api/v1/properties/available', 'properties'],
      ['unversioned list', () => '/api/properties', 'properties'],
    ])('%s shows listed properties only, with nothing private', async (_, path, key) => {
      const res = await get(path());
      expect(res.status).toBe(200);
      expect(res.body[key].map((p) => p.title)).toEqual(['Listed block']);
      expectNothingPrivate(res.body);
    });

    it.each([
      ['v2', () => `${V2}/${home._id}/public`, (b) => b.data],
      ['v1', () => `/api/v1/properties/${home._id}`, (b) => b],
      ['unversioned', () => `/api/properties/${home._id}`, (b) => b],
    ])('a listed property (%s) keeps what the public page shows', async (_, path, unwrap) => {
      const res = await get(path());
      expect(res.status).toBe(200);
      expectNothingPrivate(res.body);
      expect(unwrap(res.body)).toMatchObject({
        title: 'Listed block', type: 'apartment', bedrooms: 2, bathrooms: 1,
        rent: { amount: 50000 }, deposit: 50000, address: { area: 'Riverside', city: 'Nairobi' },
        landlord: { firstName: 'Wanjiru', lastName: 'Kamau' },
      });
      expect(unwrap(res.body).houses).toHaveLength(3);
    });

    it('an unlisted property cannot be opened by id', async () => {
      for (const path of [`${V2}/${unlisted._id}/public`, `/api/v1/properties/${unlisted._id}`, `/api/properties/${unlisted._id}`]) {
        expect((await get(path)).status).toBe(404);
      }
    });
  });

  describe('signed in', () => {
    it('a landlord lists and opens their own properties in full', async () => {
      const list = await get(V2, owner);
      expect(titles(list)).toEqual(['Listed block', 'Unlisted house']);
      expect(list.body.pagination.total).toBe(2);
      const one = await get(`${V2}/${home._id}`, owner);
      expect(one.body.data.landlord.phone).toBe(owner.user.phone);
      expect(one.body.data.houses[0].tenant).toBe(String(tenant.user._id));
      expect((await get(`${V2}/by-landlord/${owner.user._id}`, owner)).body.count).toBe(2);
    });

    it('another landlord sees none of it, whatever they filter by', async () => {
      for (const q of ['', `?landlord=${owner.user._id}`, '?search=block', '?landlord[$ne]=x', '?status[$ne]=x']) {
        const res = await get(`${V2}${q}`, other);
        expect(res.body.data || []).toEqual([]);
      }
      expect((await get(`${V2}/${home._id}`, other)).status).toBe(404);
      expect((await get(`${V2}/by-landlord/${owner.user._id}`, other)).status).toBe(403);
      expectNothingPrivate((await get(`/api/v1/properties/${home._id}`, other)).body);
    });

    it('an agent sees properties assigned to them', async () => {
      expect(titles(await get(V2, agent))).toEqual(['Listed block']);
      expect((await get(`${V2}/${home._id}`, agent)).status).toBe(200);
      expect((await get(`${V2}/${unlisted._id}`, agent)).status).toBe(404);
    });

    it('managers and admins see every property', async () => {
      for (const who of [manager, admin]) {
        expect(titles(await get(V2, who))).toEqual(['Listed block', 'Unlisted house']);
        expect((await get(`${V2}/${unlisted._id}`, who)).status).toBe(200);
        expect((await get(`${V2}/by-landlord/${owner.user._id}`, who)).body.count).toBe(2);
      }
    });

    it('someone who also holds the manager role sees every property', async () => {
      const both = await makeUser('landlord', { roles: ['landlord', 'manager'] });
      expect(titles(await get(V2, both))).toEqual(['Listed block', 'Unlisted house']);
    });

    it('a tenant opens their own home, without their neighbours', async () => {
      const res = await get(`${V2}/${home._id}`, tenant);
      expect(res.status).toBe(200);
      expect(res.body.data.houses.map((h) => h.houseNumber)).toEqual(['A1']);
      expect(res.body.data.landlord.phone).toBe(owner.user.phone);
      expect(JSON.stringify(res.body)).not.toContain(String(neighbour.user._id));
      expect(JSON.stringify(res.body)).not.toContain('4821');
      expect((await get(V2, tenant)).body.data).toEqual([]);
      expect((await get(`${V2}/${unlisted._id}`, tenant)).status).toBe(404);
    });

    it('a tenant with an active lease can open the property', async () => {
      const leaseholder = await makeUser('tenant');
      await makeLease(leaseholder.user._id, unlisted._id, owner.user._id);
      expect((await get(`${V2}/${unlisted._id}`, leaseholder)).status).toBe(200);
      expect((await get(`${V2}/${unlisted._id}`, neighbour)).status).toBe(404);
    });
  });
});
