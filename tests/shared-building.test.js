// The things tenants, landlords, agents and vendors do together: each side must
// see the same record, and nobody else may.
const fs = require('fs');
const path = require('path');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../server').app;
const { makeUser, makeProperty, makeLease } = require('./helpers/factories');
const Vendor = require('../models/vendor.model');
const User = require('../models/user.model');
const Contact = require('../models/contact.model');
const Transaction = require('../models/transaction.model');
const Invoice = require('../models/invoice.model');
const MoveOutRequest = require('../models/move-out-request.model');

let mongoServer, landlord, otherLandlord, agent, manager, tenant, stranger, vendor, vendorProfile, home, elsewhere, lease;
const call = (method, url, who, body) => {
  const r = request(app)[method](`/api${url}`);
  if (who) r.set('Authorization', `Bearer ${who.token}`);
  return body ? r.send(body) : r;
};

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  [landlord, otherLandlord, agent, manager, tenant, stranger, vendor] = await Promise.all(['landlord', 'landlord', 'agent', 'manager', 'tenant', 'tenant', 'vendor'].map((r) => makeUser(r)));
  home = await makeProperty(landlord.user._id, { title: 'Jacaranda Court', agent: agent.user._id, houses: [{ houseNumber: 'A1', status: 'occupied', tenant: tenant.user._id }, { houseNumber: 'A2', status: 'available' }] });
  elsewhere = await makeProperty(otherLandlord.user._id, { title: 'Elsewhere' });
  lease = await makeLease(tenant.user._id, home._id, landlord.user._id, { unit: 'A1' });
  await makeLease(stranger.user._id, elsewhere._id, otherLandlord.user._id);
  vendorProfile = await Vendor.create({ company: 'Bomba Plumbing', contact: vendor.user.phone, services: ['plumbing'], user: vendor.user._id });
});
afterAll(async () => { await mongoose.disconnect(); await mongoServer.stop(); });

describe('routes', () => {
  it('never pass the login check without calling it, which leaves the request hanging', () => {
    const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((f) => (f.isDirectory() ? files(path.join(dir, f.name)) : [path.join(dir, f.name)]));
    const bad = files(path.join(__dirname, '../routes')).filter((f) => f.endsWith('.js') && /(^\s*|[[,(]\s*)authenticate\s*,\s*(?!optional)[\w[]/m.test(fs.readFileSync(f, 'utf8').replace(/\{[^}]*\}\s*=\s*require\([^)]*\);?/g, '')));
    expect(bad).toEqual([]);
  });
  it.each(['/users/profile', '/transactions/history'])('%s answers', async (url) => {
    expect((await call('get', url, landlord)).status).toBe(200);
  });
});

describe('a repair', () => {
  let id;
  it('is reported by the tenant without naming the property', async () => {
    const res = await call('post', '/repairs', tenant, { title: 'Leaking tap', description: 'Kitchen tap drips', category: 'plumbing', priority: 'high' });
    expect(res.status).toBe(201);
    expect(res.body.repair).toMatchObject({ property: 'Jacaranda Court', unit: 'A1', status: 'reported', title: 'Leaking tap' });
    id = res.body.repair.id;
  });
  it('reaches the landlord, agent and manager, and nobody else', async () => {
    for (const who of [landlord, agent, manager]) expect((await call('get', '/repairs', who)).body.repairs.map((r) => r.id)).toEqual([id]);
    for (const who of [otherLandlord, stranger, vendor]) {
      expect((await call('get', '/repairs', who)).body.repairs).toEqual([]);
      expect((await call('get', `/repairs/${id}`, who)).status).toBe(404);
      expect((await call('put', `/repairs/${id}`, who, { status: 'completed' })).status).toBe(404);
    }
    expect((await call('get', '/notifications', landlord)).body.data[0].title).toContain('Jacaranda Court');
  });
  it('goes to a vendor, who does it, and the tenant rates it', async () => {
    expect((await call('put', `/repairs/${id}`, landlord, { vendorId: String(vendorProfile._id), note: 'Please go today' })).body.repair).toMatchObject({ status: 'assigned', vendor: { name: 'Bomba Plumbing' } });
    expect((await call('get', '/repairs', vendor)).body.repairs.map((r) => r.id)).toEqual([id]);
    expect((await call('put', `/repairs/${id}`, vendor, { status: 'cancelled' })).status).toBe(400);
    await call('put', `/repairs/${id}`, vendor, { status: 'in_progress' });
    expect((await call('put', `/repairs/${id}`, tenant, { status: 'cancelled' })).status).toBe(400);
    expect((await call('put', `/repairs/${id}`, tenant, { rating: 5 })).status).toBe(400);
    expect((await call('put', `/repairs/${id}`, vendor, { status: 'completed', cost: 2500 })).body.repair).toMatchObject({ status: 'completed', cost: 2500 });
    expect((await call('put', `/repairs/${id}`, tenant, { rating: 5, feedback: 'Quick' })).body.repair).toMatchObject({ rating: 5 });
    expect((await call('get', `/repairs/${id}`, tenant)).body.repair.statusHistory.map((h) => h.status)).toEqual(['reported', 'assigned', 'in_progress', 'completed']);
  });
  it('sent straight to a vendor shows for the landlord too', async () => {
    const res = await call('post', `/tenant/vendors/${vendorProfile._id}/request`, tenant, { serviceType: 'electrical', description: 'Socket sparks' });
    expect(res.status).toBe(201);
    for (const who of [tenant, landlord, vendor]) expect((await call('get', '/repairs?status=reported', who)).body.repairs.map((r) => r.description)).toEqual(['Socket sparks']);
  });
  it('needs a home', async () => {
    expect((await call('post', '/repairs', await makeUser('tenant'), { description: 'x' })).status).toBe(400);
  });
});

describe('requests a landlord answers', () => {
  const inbox = async (who) => (await call('get', '/requests', who)).body.requests;
  it('collects renewals, move-outs, deposits, emergencies and enquiries', async () => {
    expect((await call('post', '/tenant/lease/renew', tenant, { requestedTermMonths: 12 })).status).toBe(201);
    expect((await call('post', '/tenant/lease/renew', tenant, { requestedTermMonths: 12 })).status).toBe(409);
    expect((await call('post', '/tenant/emergency/report', tenant, { emergencyType: 'fire', severity: 'high' })).status).toBe(201);
    const move = await call('post', '/tenant/move-out/request', tenant, { propertyId: home._id, leaseId: lease._id, moveOutDate: '2027-03-01', reason: 'New job' });
    expect(move.status).toBe(201);
    expect((await call('post', '/tenant/deposit/refund', tenant, { moveOutRequestId: move.body.moveOutRequest.id, depositAmount: 30000, bankDetails: { bankName: 'M-Pesa', accountNumber: '254700000011', accountName: 'T' } })).status).toBe(201);
    expect((await call('post', `/v2/properties/${home._id}/interest`, stranger, { message: 'Can I view it?' })).status).toBe(201);
    expect((await inbox(landlord)).map((r) => r.kind).sort()).toEqual(['deposit', 'emergency', 'enquiry', 'moveout', 'renewal']);
    expect(await inbox(otherLandlord)).toEqual([]);
    expect((await call('get', '/requests', tenant)).status).toBe(403);
  });
  it('sends the answer back to the tenant', async () => {
    const renewal = (await inbox(landlord)).find((r) => r.kind === 'renewal');
    expect((await call('put', `/requests/renewal/${renewal.id}`, otherLandlord, { status: 'approved' })).status).toBe(404);
    expect((await call('put', `/requests/renewal/${renewal.id}`, landlord, { status: 'paid' })).status).toBe(400);
    expect((await call('put', `/requests/renewal/${renewal.id}`, landlord, { status: 'approved', note: 'Same rent' })).status).toBe(200);
    expect((await call('get', '/tenant/lease/renewals', tenant)).body.requests[0]).toMatchObject({ status: 'approved', answer: 'Same rent' });
    expect((await call('get', '/notifications', tenant)).body.data[0].message).toBe('Same rent');
  });
  it('takes deductions off the deposit in the lease, whatever the tenant typed, but never more than it', async () => {
    const deposit = (await inbox(landlord)).find((r) => r.kind === 'deposit');
    const answer = (deductions) => call('put', `/requests/deposit/${deposit.id}`, landlord, { status: 'approved', deductions });
    expect((await answer([{ description: 'Door', amount: 60000 }])).status).toBe(400);
    expect((await answer([{ description: 'Door', amount: 5000 }])).body.request.amount).toBe(45000);
  });
  it('a cancelled move-out really is cancelled', async () => {
    const move = await MoveOutRequest.findOne({ tenant: tenant.user._id });
    expect((await call('delete', `/tenant/move-out/request/${move._id}`, stranger)).status).toBe(404);
    expect((await call('delete', `/tenant/move-out/request/${move._id}`, tenant)).status).toBe(200);
    expect((await MoveOutRequest.findById(move._id)).status).toBe('cancelled');
  });
  it('refuses a move-out on somebody else\'s lease', async () => {
    expect((await call('post', '/tenant/move-out/request', stranger, { propertyId: home._id, leaseId: lease._id, moveOutDate: '2027-03-01', reason: 'x' })).status).toBe(404);
  });
});

describe('what a building shares', () => {
  it('notices, posts and alerts stay in the building', async () => {
    expect((await call('post', '/notices', landlord, { title: 'Water off', message: 'Tuesday 9 to 12' })).body.told).toBe(1);
    expect((await call('post', '/notices', landlord, { title: 'x', message: 'y', propertyId: String(elsewhere._id) })).status).toBe(404);
    await call('post', '/tenant/bulletin', tenant, { title: 'Sofa for sale', content: 'KSh 8,000' });
    const read = async (who) => ({ n: (await call('get', '/tenant/announcements', who)).body.announcements.length, p: (await call('get', '/tenant/bulletin', who)).body.posts.length, a: (await call('get', '/tenant/emergency/alerts', who)).body.alerts.length });
    expect(await read(tenant)).toEqual({ n: 1, p: 1, a: 1 });
    expect(await read(stranger)).toEqual({ n: 0, p: 0, a: 0 });
  });
  it('bills go from the landlord to one tenant', async () => {
    const make = (who) => call('post', '/utility-bills', who, { tenantId: String(tenant.user._id), type: 'water', amount: 1200, period: '2026-12' });
    expect((await make(otherLandlord)).status).toBe(404);
    const { bill } = (await make(landlord)).body;
    expect((await call('get', `/tenant/utilities/${bill._id}`, tenant)).body.bill.amount).toBe(1200);
    expect((await call('get', `/tenant/utilities/${bill._id}`, stranger)).status).toBe(404);
  });
  it('tenant records are limited to the landlord\'s own', async () => {
    expect((await call('get', '/residents', landlord)).body.residents).toEqual([expect.objectContaining({ unit: 'A1', property: 'Jacaranda Court' })]);
    expect((await call('get', '/residents', otherLandlord)).body.residents.map((r) => r.property)).toEqual(['Elsewhere']);
    expect((await call('post', '/tenants', otherLandlord, { user: String(tenant.user._id), property: String(home._id), houseNumber: 'A1' })).status).toBe(404);
  });
  it('the numbers come from the landlord\'s own units, invoices and repairs', async () => {
    await Invoice.create({ tenant: tenant.user._id, landlord: landlord.user._id, property: home._id, lease: lease._id, lineItems: [{ description: 'Rent', amount: 30000 }], periodCovered: { from: '2026-11-01', to: '2026-11-30' }, dueDate: '2026-11-05' });
    const { totals } = (await call('get', '/portfolio/summary', landlord)).body;
    expect(totals).toMatchObject({ properties: 1, units: 2, occupied: 1, vacant: 1, occupancyRate: 50, outstanding: 30000, overdueInvoices: 1, expenses: 2500 });
    expect((await call('get', '/portfolio/summary', otherLandlord)).body.totals.outstanding).toBe(0);
    expect((await call('get', '/reports/financial', landlord)).status).toBe(200);
  });
  it('the tenant is told what they owe', async () => {
    const res = await call('get', '/tenant/rent/current', tenant);
    expect(res.body).toMatchObject({ amount: 30000, balance: 30000, status: 'overdue', dueDate: '2026-11-05', unit: 'A1' });
    const paidUp = (await call('get', '/tenant/rent/current', stranger)).body;
    expect(paidUp.status).toBe('paid');
    expect(paidUp.dueDate).toMatch(/^\d{4}-\d\d-\d\d$/);
  });
  it.each(['/leases', '/vendors', '/documents', '/maintenance', '/maintenance-requests', '/maintenance-requests/open', '/communications', '/notifications', '/messages/conversations/1', '/repairs', '/config'])('%s needs a login', async (url) => {
    expect((await call('get', url)).status).toBe(401);
  });
  it('a stranger cannot finish a job, which pays a vendor', async () => {
    const { MaintenanceRequest } = require('../models');
    const job = await MaintenanceRequest.findOne({});
    for (const who of [null, tenant, otherLandlord]) expect((await call('post', `/maintenance-requests/${job._id}/complete`, who, { actualCost: 90000 })).status).toBeGreaterThanOrEqual(401);
    expect((await MaintenanceRequest.findById(job._id)).status).not.toBe('completed');
    expect((await call('get', '/maintenance-requests', otherLandlord)).body.data).toEqual([]);
    expect((await call('get', '/maintenance-requests/open', landlord)).body.count).toBe(1);
  });
  it('rent payments need a login', async () => {
    expect((await call('get', '/rent-payments')).status).toBe(401);
    expect((await call('get', '/rent-payments', vendor)).status).toBe(403);
  });
});

describe('contacts and deals', () => {
  let contact, deal;
  beforeAll(async () => {
    contact = (await call('post', '/contacts', agent, { firstName: 'Amina', lastName: 'Yusuf', phone: '254711222333', email: 'amina@test.co', primaryRole: 'buyer', roles: ['buyer'] })).body.data;
    deal = await Transaction.create({ reference: 'TX-1', user: agent.user._id, dealType: 'lease', property: elsewhere._id, amount: 45000, type: 'rent', mpesa: { phone: '254722334455' }, contacts: [{ contact: contact._id, role: 'tenant' }] });
  });
  it('belong to the agent who made them', async () => {
    const seen = async (who) => [(await call('get', '/contacts', who)).body.data.length, (await call('get', '/v2/transactions/pipeline/active', who)).body.data.length, (await call('get', '/v2/transactions/stats/pipeline', who)).body.data.length];
    expect(await seen(agent)).toEqual([1, 1, 1]);
    expect(await seen(landlord)).toEqual([0, 0, 0]);
    expect((await seen(manager))[1]).toBe(1);
  });
  it('cannot be opened or changed by others', async () => {
    for (const [method, url] of [['get', `/contacts/${contact._id}`], ['delete', `/contacts/${contact._id}`], ['get', `/v2/transactions/${deal._id}`], ['delete', `/v2/transactions/${deal._id}`], ['get', `/v2/transactions/by-contact/${contact._id}`]]) {
      expect((await call(method, url, landlord)).status).toBe(404);
    }
    expect(await Contact.exists({ _id: contact._id })).toBeTruthy();
  });
});

describe('messages and notifications', () => {
  it('are only for the people in them', async () => {
    const people = (await call('get', '/people-to-message', tenant)).body.people;
    expect(people.map((p) => p.role).sort()).toEqual(['agent', 'landlord']);
    const sent = await call('post', '/messages/send', tenant, { recipientId: String(landlord.user._id), message: 'Hello' });
    const conversation = sent.body.message.conversation;
    expect((await call('get', `/messages/${conversation}`, landlord)).body.map((m) => m.message)).toEqual(['Hello']);
    for (const [method, url, body] of [['get', `/messages/${conversation}`], ['get', `/messages/conversations/details/${conversation}`], ['get', `/messages/${conversation}/search?q=Hello`], ['post', '/messages/send', { conversationId: conversation, message: 'hi' }]]) {
      expect((await call(method, url, otherLandlord, body)).status).toBe(404);
    }
    expect((await call('get', `/messages/conversations/${tenant.user._id}`, otherLandlord)).body).toEqual([]);
    const note = (await call('get', '/notifications', landlord)).body.data[0];
    expect(note.title).toMatch(/^Message from/);
    expect((await call('delete', `/notifications/${note._id}`, otherLandlord)).status).toBe(404);
    expect((await call('put', `/notifications/${note._id}/read`, landlord)).status).toBe(200);
  });
});

describe('sign-up', () => {
  it('keeps what a vendor said about their work', async () => {
    const res = await call('post', '/auth/signup', null, { firstName: 'Peter', lastName: 'K', email: 'peter@vendors.test', phone: '0712345999', password: 'Str0ng!Pass9', roles: ['vendor'], companyName: 'Kip Electrical', services: ['electrical', 'nonsense'], businessRegistrationNumber: 'BN-1' });
    expect(res.status).toBe(201);
    const user = await User.findOne({ email: 'peter@vendors.test' });
    expect(user.roleDetails).toMatchObject({ companyName: 'Kip Electrical', businessRegistrationNumber: 'BN-1' });
    expect(await Vendor.findOne({ user: user._id })).toMatchObject({ company: 'Kip Electrical', services: ['electrical'] });
  });
});

it('a listed home opens from the listings page', async () => {
  const listed = (await call('get', '/v2/properties/public')).body.data.map((p) => p._id);
  expect(listed).toContain(String(home._id));
  for (const id of listed) expect((await call('get', `/v2/properties/${id}/public`)).status).toBe(200);
});
