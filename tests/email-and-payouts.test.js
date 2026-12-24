// Codes that must arrive, and money that must only leave once.
const express = require('express');
const mongoose = require('mongoose');
const request = require('supertest');
const { MongoMemoryServer } = require('mongodb-memory-server');

jest.mock('../services/emailService', () => ({ sendEmail: jest.fn(async () => true) }));
const mailer = require('../services/emailService');
const templated = require('../services/email.service');
const User = require('../models/user.model');
const Wallet = require('../models/vendor-wallet.model');
const Withdrawal = require('../models/withdrawal.model');
const { generateToken } = require('../utils/auth');

let db, app, vendor, token;
beforeAll(async () => {
  db = await MongoMemoryServer.create();
  await mongoose.connect(db.getUri());
  vendor = await User.create({ phone: '254733000222', firstName: 'Vera', lastName: 'Fundi', email: 'vera@example.com', role: 'vendor', password: 'password123' });
  token = generateToken({ id: vendor._id, role: 'vendor', phone: vendor.phone });
  app = express(); app.use(express.json()); app.use('/withdrawals', require('../routes/v1/withdrawal.routes'));
});
afterAll(async () => { await mongoose.disconnect(); await db.stop(); });
beforeEach(() => mailer.sendEmail.mockClear());

describe('email helper', () => {
  const sent = () => mailer.sendEmail.mock.calls[0][0];

  it('sends plain text mail given as one bundle, with the text escaped', async () => {
    await templated.sendEmail({ to: 'a@test.co', subject: 'Lease notice', text: 'Rent <b>due</b>' });
    expect(sent()).toMatchObject({ to: 'a@test.co', subject: 'Lease notice', text: 'Rent <b>due</b>' });
    expect(sent().html).toContain('Rent &lt;b&gt;due&lt;/b&gt;');
  });

  it('sends a template given as an address and a bundle', async () => {
    await templated.sendEmail('b@test.co', { template: 'paymentDispute', data: {} });
    expect(sent()).toMatchObject({ to: 'b@test.co', subject: 'We received your payment dispute' });
  });

  it('sends a template given as separate values, with attachments', async () => {
    const attachments = [{ filename: 'x.pdf', content: Buffer.from('x') }];
    await templated.sendEmail('c@test.co', 'Hello', 'generic-notification', { message: 'Water is back' }, { attachments });
    expect(sent()).toMatchObject({ to: 'c@test.co', subject: 'Hello', attachments });
    expect(sent().html).toContain('Water is back');
  });

  it('says so when nothing could be sent', async () => {
    mailer.sendEmail.mockResolvedValueOnce(false);
    expect(await templated.sendEmail('d@test.co', 'Hi', 'generic-notification', {})).toMatchObject({ success: false });
    expect(await templated.sendEmail({ subject: 'Hi', text: 'x' })).toMatchObject({ success: false });
  });
});

describe('a vendor withdrawing', () => {
  const as = (r) => r.set('Authorization', `Bearer ${token}`);
  const code = async () => { await as(request(app).post('/withdrawals/otp')).expect(200); return mailer.sendEmail.mock.calls.at(-1)[0].text.match(/(\d{6})/)[1]; };
  const ask = (amount, otp) => as(request(app).post('/withdrawals/vendor')).send({ amount, otp, destination: { phone: '0733000222' } });

  it('gets a code by email, withdraws, and sees it in the history', async () => {
    await Wallet.create({ vendorUser: vendor._id, availableBalance: 5000, totalEarned: 5000 });
    const done = await ask(3000, await code());
    expect(done.status).toBe(201);
    expect(done.body.withdrawal.remainingBalance).toBe(2000);
    expect((await Wallet.findOne({ vendorUser: vendor._id })).availableBalance).toBe(2000);
    const history = await as(request(app).get('/withdrawals')).expect(200);
    expect(history.body.withdrawals.map((w) => w.amount)).toEqual([3000]);
  });

  it('cannot take more than is there, however the requests arrive', async () => {
    const refused = await ask(2500, await code());
    expect(refused.status).toBe(400);
    expect(refused.body.error).toMatch(/2,000/);
    await User.updateOne({ _id: vendor._id }, { mfaEnabled: true, mfaSecret: 'x' });
    const verify = jest.spyOn(require('../services/mfa.service'), 'verifyToken').mockReturnValue(true);
    const both = await Promise.all([1, 2].map(() => as(request(app).post('/withdrawals/vendor')).send({ amount: 1500, totpToken: '123456', destination: { phone: '0733000222' } })));
    verify.mockRestore();
    expect(both.map((r) => r.status).sort()).toEqual([201, 400]);
    expect((await Wallet.findOne({ vendorUser: vendor._id })).availableBalance).toBe(500);
    expect(await Withdrawal.countDocuments({ user: vendor._id })).toBe(2);
  });
});
