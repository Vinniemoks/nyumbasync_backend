// Unpaid rent moves to the next bill. It must be owed once, never twice.
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

jest.mock('../services/email.service', () => ({ sendEmail: jest.fn(async () => ({ success: true })) }));
const Invoice = require('../models/invoice.model');
const Lease = require('../models/lease.model');
const Notification = require('../models/notification.model');
require('../models/user.model');
require('../models/property.model');
const bills = require('../services/invoice.service');
const { runMonthlyBilling } = require('../jobs/billing.scheduler');

const id = () => new mongoose.Types.ObjectId();
const OPEN = ['issued', 'sent', 'overdue', 'partially_paid'];
const lease = (more = {}) => Lease.create({
  property: id(), tenant: id(), landlord: id(), startDate: new Date(2025, 11, 1), endDate: new Date(2026, 11, 1), status: 'active',
  terms: { durationMonths: 12, rentAmount: 35000, depositAmount: 35000, rentDueDate: 5, lateFeePercentage: 10 }, ...more,
});
const bill = async (l, month) => (await Invoice.generateForLease(l, new Date(2026, month, 15))).invoice;
const again = (i) => Invoice.findById(i._id);
const owed = async (l) => (await Invoice.find({ lease: l._id, status: { $in: OPEN } })).reduce((n, i) => n + i.total - i.amountPaid, 0);
const pay = (amount) => ({ _id: id(), amount });

let db;
beforeAll(async () => { db = await MongoMemoryServer.create(); await mongoose.connect(db.getUri()); await Invoice.init(); });
afterAll(async () => { await mongoose.disconnect(); await db.stop(); });
afterEach(() => Promise.all([Invoice.deleteMany({}), Lease.deleteMany({}), Notification.deleteMany({})]));

describe('unpaid rent', () => {
  it('is owed once after the next bill goes out', async () => {
    const l = await lease();
    const jan = await bill(l, 0); await bills.issueInvoice(jan._id);
    const feb = await bill(l, 1); await bills.issueInvoice(feb._id);
    expect(await owed(l)).toBe(70000);
    expect(await again(jan)).toMatchObject({ status: 'void', carriedTo: feb._id });
  });

  it('counts a payment made after the next bill was drafted', async () => {
    const l = await lease();
    const jan = await bill(l, 0); await bills.issueInvoice(jan._id);
    const feb = await bill(l, 1);
    await bills.markPaid(await again(jan), pay(35000));
    await bills.issueInvoice(feb._id);
    expect((await again(feb)).total).toBe(35000);
    expect((await again(jan)).status).toBe('paid');
    expect(await owed(l)).toBe(35000);
  });

  it('sends a payment for the closed bill to the bill that took it over', async () => {
    const l = await lease();
    const jan = await bill(l, 0); await bills.issueInvoice(jan._id);
    const feb = await bill(l, 1); await bills.issueInvoice(feb._id);
    const settled = await bills.settleForPayment({ invoiceId: jan._id, payment: pay(20000) });
    expect(String(settled._id)).toBe(String(feb._id));
    expect(await owed(l)).toBe(50000);
  });

  it('adds up when bills are sent out of order', async () => {
    const l = await lease();
    const jan = await bill(l, 0); await bills.issueInvoice(jan._id);
    const feb = await bill(l, 1); const mar = await bill(l, 2);
    await bills.issueInvoice(mar._id); await bills.issueInvoice(feb._id);
    expect(await owed(l)).toBe(105000);
  });

  it('spreads one payment over every open bill', async () => {
    const l = await lease();
    const feb = await bill(l, 1); const mar = await bill(l, 2);
    await bills.issueInvoice(mar._id); await bills.issueInvoice(feb._id);
    await bills.settleForPayment({ invoiceId: feb._id, payment: pay(60000) });
    expect((await again(feb)).status).toBe('paid');
    expect(await again(mar)).toMatchObject({ status: 'partially_paid', amountPaid: 25000 });
    await bills.settleForPayment({ invoiceId: mar._id, payment: pay(15000) });
    expect((await again(mar)).amountPaid).toBe(40000);
  });

  it('gives an overpayment back once', async () => {
    const l = await lease();
    const jan = await bill(l, 0); await bills.issueInvoice(jan._id);
    await bills.markPaid(await again(jan), pay(45000));
    const feb = await bill(l, 1); const mar = await bill(l, 2);
    await bills.issueInvoice(feb._id); await bills.issueInvoice(mar._id);
    expect(await owed(l)).toBe(60000);
    expect((await again(jan)).status).toBe('paid');
  });
});

describe('late rent', () => {
  it('is late from the day after it is due', async () => {
    const l = await lease();
    const jan = await bill(l, 0); await bills.issueInvoice(jan._id);
    await bills.applyLateFees(new Date(2026, 0, 5, 7));
    expect((await again(jan)).lateFee).toBe(0);
    await bills.applyLateFees(new Date(2026, 0, 6, 7));
    expect((await again(jan)).lateFee).toBe(3500);
  });

  it('charges the fee on the rent, not on older debt or water', async () => {
    const l = await lease();
    const jan = await bill(l, 0); await bills.issueInvoice(jan._id);
    const feb = await bill(l, 1); await bills.addLineItems(feb._id, [{ type: 'service', description: 'Bins', amount: 1000 }]);
    await bills.issueInvoice(feb._id);
    await bills.applyLateFees(new Date(2026, 1, 9));
    expect((await again(feb)).lateFee).toBe(3500);
  });

  it('never makes a first bill due before the tenant moves in', async () => {
    const l = await lease({ startDate: new Date(2026, 0, 24) });
    expect((await bill(l, 0)).dueDate).toEqual(new Date(2026, 0, 24));
    expect((await bill(l, 1)).dueDate).toEqual(new Date(2026, 1, 5));
  });
});

describe('repairing bills from before', () => {
  // How the old code left things: each bill open, each holding the last one's debt.
  const old = async (l, months, change = {}) => {
    const made = [];
    for (const m of months) { const i = await bill(l, m); i.status = 'overdue'; Object.assign(i, change[m]); await i.save(); made.push(i); }
    return made;
  };
  const { closeCarriedBills } = require('../scripts/close-carried-bills');

  it('only reports unless told to write', async () => {
    const l = await lease(); await old(l, [0, 1, 2]);
    expect(await closeCarriedBills()).toHaveLength(2);
    expect(await owed(l)).toBe(210000);
  });

  it('leaves three months of rent owed for three unpaid months', async () => {
    const l = await lease(); await old(l, [0, 1, 2]);
    await closeCarriedBills({ apply: true });
    expect(await owed(l)).toBe(105000);
    expect(await closeCarriedBills({ apply: true })).toHaveLength(0);
  });

  it('takes off a debt the tenant has since paid on the old bill', async () => {
    const l = await lease(); const [jan] = await old(l, [0, 1]);
    await bills.markPaid(await again(jan), pay(35000));
    await closeCarriedBills({ apply: true });
    expect(await owed(l)).toBe(35000);
    expect((await again(jan)).status).toBe('paid');
  });

  it('closes the old bill when the newer one, with the debt on it, is paid', async () => {
    const l = await lease(); const [, feb] = await old(l, [0, 1]);
    await bills.markPaid(await again(feb), pay(70000));
    await closeCarriedBills({ apply: true });
    expect(await owed(l)).toBe(0);
    expect((await again(feb)).total).toBe(70000);
  });

  it('leaves bills from the new code alone', async () => {
    const l = await lease();
    for (const m of [0, 1, 2]) await bills.issueInvoice((await bill(l, m))._id);
    expect(await closeCarriedBills({ apply: true })).toHaveLength(0);
    expect(await owed(l)).toBe(105000);
  });
});

describe('new bills', () => {
  it('tells the landlord they are waiting, and the tenant once sent', async () => {
    const landlord = id(), tenant = id();
    const l = await lease({ landlord, tenant });
    await runMonthlyBilling(new Date(2026, 0, 1, 6));
    expect(await Notification.findOne({ recipient: landlord })).toMatchObject({ title: 'Rent bills are ready to send', recipientRole: 'landlord' });
    expect(await Notification.countDocuments({ recipient: tenant })).toBe(0);
    await bills.issueInvoice((await Invoice.findOne({ lease: l._id }))._id);
    expect((await Notification.findOne({ recipient: tenant })).message).toBe('KSh 35,000 is due on 5 January.');
    await runMonthlyBilling(new Date(2026, 0, 1, 6));
    expect(await Notification.countDocuments({ recipient: landlord })).toBe(1);
  });
});
