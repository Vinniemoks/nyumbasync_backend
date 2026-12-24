// What the web pages rely on: photos, managers doing landlords' work, leases
// that start, grow and end, and deals.
const fs = require('fs');
const os = require('os');
const path = require('path');
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'nyumba-photos-'));
const request = require('supertest');
const sharp = require('sharp');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const app = require('../server').app;
const { makeUser, makeProperty, makeLease } = require('./helpers/factories');
const Contact = require('../models/contact.model');
const Invoice = require('../models/invoice.model');
const Lease = require('../models/lease.model');
const Property = require('../models/property.model');
const { startDueLeases } = require('../services/lease-units.service');

let mongoServer, landlord, otherLandlord, agent, manager, admin, tenant, stranger, home, elsewhere;
const DAY = 86400000;
const call = (method, url, who, body) => {
  const r = request(app)[method](`/api${url}`);
  if (who) r.set('Authorization', `Bearer ${who.token}`);
  return body ? r.send(body) : r;
};

beforeAll(async () => {
  mongoServer = await MongoMemoryServer.create();
  await mongoose.connect(mongoServer.getUri());
  [landlord, otherLandlord, agent, manager, admin, tenant, stranger] = await Promise.all(['landlord', 'landlord', 'agent', 'manager', 'admin', 'tenant', 'tenant'].map((r) => makeUser(r)));
  home = await makeProperty(landlord.user._id, { title: 'Jacaranda Court', manager: manager.user._id, agent: agent.user._id, floors: 2, houses: [{ houseNumber: 'A1', status: 'occupied', tenant: tenant.user._id }, { houseNumber: 'A2', status: 'available' }] });
  elsewhere = await makeProperty(otherLandlord.user._id, { title: 'Elsewhere', status: 'occupied', listing: { isListed: false } });
  await makeLease(tenant.user._id, home._id, landlord.user._id, { unit: 'A1', endDate: new Date(Date.now() + 60 * DAY) });
});
afterAll(async () => {
  await mongoose.disconnect(); await mongoServer.stop();
  fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
});

describe('photos', () => {
  const send = (who, file, name) => { const r = request(app).post('/api/photos'); if (who) r.set('Authorization', `Bearer ${who.token}`); return r.attach('photos', file, name); };
  it('are redrawn, without where they were taken, and then shown to anyone', async () => {
    const taken = await sharp({ create: { width: 2400, height: 1200, channels: 3, background: '#0074DC' } }).withExif({ IFD0: { Copyright: 'secret-place' } }).jpeg().toBuffer();
    const res = await send(tenant, taken, 'tap.jpg');
    expect(res.body.photos).toHaveLength(1);
    expect(res.body.photos[0]).toMatch(/\/photos\/[a-f0-9]{32}\.webp$/);
    const shown = await request(app).get(new URL(res.body.photos[0]).pathname).buffer().parse((r, done) => { const parts = []; r.on('data', (d) => parts.push(d)); r.on('end', () => done(null, Buffer.concat(parts))); });
    expect(shown.status).toBe(200);
    expect(await sharp(shown.body).metadata()).toMatchObject({ format: 'webp', width: 1600 });
    expect(shown.body.includes('secret-place')).toBe(false);
  });
  it('refuse anything that is not a picture, and anyone without a login', async () => {
    const page = Buffer.from('<script>alert(1)</script>');
    expect((await send(tenant, page, 'tap.jpg')).status).toBe(400);
    expect((await send(null, page, 'tap.jpg')).status).toBe(401);
    for (const name of ['..%2f..%2fserver.js', `${'a'.repeat(32)}.webp`]) expect((await request(app).get(`/photos/${name}`)).status).toBe(404);
  });
  it('on a repair can only be real photo links', async () => {
    const res = await call('post', '/repairs', tenant, { title: 'Broken lock', description: 'The front door will not lock', category: 'other', priority: 'high', photos: ['javascript:alert(1)', 'https://example.com/a.webp'] });
    expect(res.body.repair.photos).toEqual(['https://example.com/a.webp']);
  });
});

describe('rent paperwork', () => {
  let invoice;
  beforeAll(async () => {
    const lease = await Lease.findOne({ tenant: tenant.user._id });
    invoice = await Invoice.create({ lease: lease._id, periodCovered: { from: new Date(2027, 0, 1), to: new Date(2027, 0, 31) }, tenant: tenant.user._id, landlord: landlord.user._id, property: home._id, period: '2027-01', dueDate: new Date(Date.now() + 5 * DAY), status: 'draft', lineItems: [{ description: 'Rent', amount: 50000 }], subtotal: 50000, total: 50000 });
  });
  it('can be handled by the manager of the building', async () => {
    const res = await call('post', `/invoices/${invoice._id}/line-items`, manager, { items: [{ type: 'service', description: 'Water', amount: 800 }] });
    expect(res.status).toBe(200);
    expect((await call('post', `/invoices/${invoice._id}/issue`, manager)).status).toBe(200);
    expect((await Invoice.findById(invoice._id)).lineItems).toHaveLength(2);
    for (const who of [landlord, manager, tenant]) expect(JSON.stringify((await call('get', '/invoices', who)).body)).toContain(String(invoice._id));
    for (const who of [otherLandlord, stranger]) {
      expect(JSON.stringify((await call('get', '/invoices', who)).body)).not.toContain(String(invoice._id));
      expect((await call('get', `/invoices/${invoice._id}`, who)).status).toBeGreaterThanOrEqual(403);
    }
  });
  it('cannot be touched by another landlord or by tenants', async () => {
    for (const who of [otherLandlord, tenant, stranger]) {
      for (const action of ['issue', 'remind', 'send']) expect((await call('post', `/invoices/${invoice._id}/${action}`, who)).status).toBe(403);
    }
  });
  it('and documents are only filed under your own buildings and tenants', async () => {
    const file = (who, fields) => { const r = request(app).post('/api/documents/upload').set('Authorization', `Bearer ${who.token}`); Object.entries(fields).forEach(([k, v]) => r.field(k, String(v))); return r.attach('file', Buffer.from('%PDF-1.4 test'), { filename: 'rules.pdf', contentType: 'application/pdf' }); };
    expect((await file(landlord, { propertyId: home._id, tenantId: tenant.user._id, name: 'Rules' })).status).toBe(201);
    expect((await file(agent, { propertyId: home._id, name: 'Viewing notes' })).status).toBe(201);
    expect((await file(landlord, { propertyId: elsewhere._id })).status).toBe(404);
    expect((await file(otherLandlord, { tenantId: tenant.user._id })).status).toBe(404);
  });
});

describe('a lease', () => {
  it('signed ahead of time starts on its day', async () => {
    const newcomer = await makeUser('tenant');
    const signed = await makeLease(newcomer.user._id, home._id, landlord.user._id, { unit: 'A2', status: 'pending', signedAt: new Date(), signatures: { tenant: { signed: true, signedAt: new Date() }, landlord: { signed: true, signedAt: new Date() } }, startDate: new Date(Date.now() + 3 * DAY), endDate: new Date(Date.now() + 300 * DAY) });
    await startDueLeases({});
    expect((await Lease.findById(signed._id)).status).toBe('pending');
    await startDueLeases({}, new Date(Date.now() + 4 * DAY));
    expect((await Lease.findById(signed._id)).status).toBe('active');
  });
  it('nobody signed never starts', async () => {
    const draft = await makeLease(stranger.user._id, home._id, landlord.user._id, { status: 'pending', startDate: new Date(Date.now() - DAY), endDate: new Date(Date.now() + 300 * DAY) });
    await startDueLeases({});
    expect((await Lease.findById(draft._id)).status).toBe('pending');
    await Lease.deleteOne({ _id: draft._id });
  });
  it('gets longer when its renewal is approved, once', async () => {
    const before = await Lease.findOne({ tenant: tenant.user._id });
    expect((await call('post', '/tenant/lease/renew', tenant, { requestedTermMonths: 6 })).status).toBe(201);
    const ask = (await call('get', '/requests', landlord)).body.requests.find((r) => r.kind === 'renewal');
    expect((await call('put', `/requests/renewal/${ask.id}`, landlord, { status: 'approved' })).status).toBe(200);
    await call('put', `/requests/renewal/${ask.id}`, landlord, { status: 'approved' });
    const months = (d) => d.getFullYear() * 12 + d.getMonth();
    expect(months((await Lease.findById(before._id)).endDate) - months(before.endDate)).toBe(6);
  });
  it('keeps its building from being deleted', async () => {
    expect((await call('delete', `/v2/properties/${home._id}`, landlord)).status).toBe(409);
    expect(await Property.exists({ _id: home._id })).toBeTruthy();
  });
  it('ends, and frees the house, when the move-out is finished', async () => {
    const lease = await Lease.findOne({ tenant: tenant.user._id });
    const move = await call('post', '/tenant/move-out/request', tenant, { propertyId: home._id, leaseId: lease._id, moveOutDate: new Date(Date.now() + 40 * DAY), reason: 'New job' });
    expect(move.status).toBe(201);
    const id = move.body.moveOutRequest.id || move.body.moveOutRequest._id;
    expect((await call('put', `/requests/moveout/${id}`, otherLandlord, { status: 'completed' })).status).toBe(404);
    expect((await call('put', `/requests/moveout/${id}`, landlord, { status: 'completed' })).status).toBe(200);
    expect((await Lease.findById(lease._id)).status).toBe('terminated');
    const house = (await Property.findById(home._id)).houses.find((h) => h.houseNumber === 'A1');
    expect([house.status, house.tenant]).toEqual(['available', undefined]);
    expect((await call('get', '/tenant/move-out/current', tenant)).body.status).toBe('completed');
  });
});

describe('a property', () => {
  const NEW = { title: 'New Place', description: 'Bright homes close to the shops, the school and the bus stage.', type: 'apartment', bedrooms: 1, bathrooms: 1, address: { area: 'Kilimani', city: 'Nairobi', county: 'Nairobi' }, rent: { amount: 30000 }, deposit: 30000, floors: 1, houses: [{ houseNumber: '1', floor: 0 }] };
  it('belongs to whoever adds it, not to a name in the request', async () => {
    const res = await call('post', '/v2/properties', landlord, { ...NEW, landlord: otherLandlord.user._id });
    expect(res.status).toBe(201);
    expect(String(res.body.data.landlord)).toBe(String(landlord.user._id));
  });
  it('can be added for an owner by an admin', async () => {
    expect(String((await call('post', '/v2/properties', admin, { ...NEW, title: 'Theirs', landlord: otherLandlord.user._id })).body.data.landlord)).toBe(String(otherLandlord.user._id));
  });
});

describe('a deal', () => {
  let contact, deal;
  beforeAll(async () => {
    contact = (await call('post', '/contacts', agent, { firstName: 'Amina', lastName: 'Yusuf', phone: '254711222333', primaryRole: 'lead', roles: ['lead'], buyerProfile: { status: 'hot', criteria: { maxPrice: 60000, locations: ['Kilimani'] } } })).body.data;
  });
  it('can be started, moved and finished', async () => {
    const made = await call('post', '/v2/transactions', agent, { dealType: 'lease', amount: 45000, property: home._id, contacts: [{ contact: contact._id, role: 'tenant', isPrimary: true }], reference: 'MINE', status: 'completed' });
    expect(made.status).toBe(201);
    deal = made.body.data;
    expect(deal.reference).toMatch(/^DEAL-/);
    expect(deal.status).not.toBe('completed');
    for (const [method, url, body] of [['put', 'stage', { stage: 'qualified' }], ['post', 'tasks', { title: 'Call back' }], ['post', 'notes', { content: 'Likes the balcony' }]]) expect((await call(method, `/v2/transactions/${deal._id}/${url}`, agent, body)).body.success).toBe(true);
    const seen = (await call('get', `/v2/transactions/${deal._id}`, agent)).body.data;
    expect(seen).toMatchObject({ pipeline: { stage: 'qualified' }, property: { title: 'Jacaranda Court' }, tasks: [{ title: 'Call back' }], notes: [{ content: 'Likes the balcony' }] });
    expect(seen.contacts[0].contact.firstName).toBe('Amina');
    expect((await call('put', `/v2/transactions/${deal._id}/tasks/${seen.tasks[0]._id}/complete`, agent)).body.data.tasks[0].status).toBe('completed');
  });
  it('keeps its reference and owner when it is edited', async () => {
    const res = await call('put', `/v2/transactions/${deal._id}`, agent, { amount: 47000, reference: 'MINE', user: stranger.user._id });
    expect(res.body.data).toMatchObject({ amount: 47000, reference: deal.reference, user: String(agent.user._id) });
  });
  it('cannot be used to read somebody else\'s building or contacts', async () => {
    const theirs = await Contact.create({ firstName: 'Private', lastName: 'Person', phone: '254700111222', primaryRole: 'lead', roles: ['lead'], assignedTo: manager.user._id });
    expect((await call('post', '/v2/transactions', agent, { dealType: 'sale', amount: 1, property: elsewhere._id })).status).toBe(400);
    expect((await call('post', '/v2/transactions', agent, { dealType: 'sale', amount: 1, contacts: [{ contact: theirs._id, role: 'buyer' }] })).status).toBe(400);
    expect((await call('post', `/v2/transactions/${deal._id}/contacts`, agent, { contactId: theirs._id, role: 'buyer' })).status).toBe(400);
  });
  it('contact keeps what was written about them', async () => {
    const id = contact._id;
    await call('post', `/contacts/${id}/interactions`, agent, { type: 'call', notes: 'Wants two bedrooms' });
    await call('put', `/contacts/${id}`, agent, { nextFollowUpDate: '2020-01-01', interactions: [] });
    const seen = (await call('get', `/contacts/${id}`, agent)).body.data;
    expect(seen.interactions[0].notes).toBe('Wants two bedrooms');
    expect(seen.buyerProfile).toMatchObject({ status: 'hot', criteria: { maxPrice: 60000 } });
    expect((await call('get', '/contacts/overdue-followups', agent)).body.data.map((c) => c._id)).toEqual([id]);
    expect((await call('get', '/contacts/hot-leads', agent)).body.data.map((c) => c._id)).toEqual([id]);
  });
});

it('a notification that should also go by email or text really does', async () => {
  const email = require('../services/email.service');
  const sms = require('../services/sms.service');
  const mail = jest.spyOn(email, 'sendEmail').mockResolvedValue({ success: true });
  const text = jest.spyOn(sms, 'sendSMS').mockResolvedValue({ success: true });
  const person = await Contact.create({ firstName: 'Otieno', lastName: 'Fundi', email: 'fundi@test.co', phone: '254700999888', primaryRole: 'contractor', roles: ['contractor'] });
  await require('../services/notification.service').notifyVendor(person._id, 'system_alert', { title: 'New job', message: 'Leaking tap', actionUrl: '/repairs/1', data: { message: 'other' } });
  expect(mail).toHaveBeenCalledWith('fundi@test.co', 'New job', 'generic-notification', expect.objectContaining({ message: 'Leaking tap', actionUrl: expect.stringMatching(/^https?:.+\/repairs\/1$/) }));
  expect(text).toHaveBeenCalledWith('254700999888', 'New job: Leaking tap');
  mail.mockRestore(); text.mockRestore();
});

describe('admin pages', () => {
  it('get answers from the server\'s own reports', async () => {
    expect((await call('get', '/audit/stats', admin)).status).toBe(200);
    expect([200, 503]).toContain((await call('get', '/monitoring/health')).status);
  });
  it('count homes and money the way the money pages do', async () => {
    const [stats, money] = await Promise.all([call('get', '/admin/dashboard/stats', admin), call('get', '/portfolio/summary', admin)]);
    expect(stats.status).toBe(200);
    expect(money.body.totals.occupied).toBeGreaterThan(0);
    expect(stats.body.stats.occupancyRate).toBe(money.body.totals.occupancyRate);
    expect(stats.body.stats.monthlyRevenue).toBe(money.body.months.at(-1).collected);
  });
  it('show every invitation to admins, who may look but not invite', async () => {
    expect((await call('get', '/onboarding/invites', admin)).status).toBe(200);
    expect((await call('post', '/onboarding/invites', admin, {})).status).toBe(403);
  });
});
