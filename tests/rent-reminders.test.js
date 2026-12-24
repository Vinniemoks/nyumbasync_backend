// The daily emails about rent: what is still owed, to whom, and only once.
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');

jest.mock('../services/email.service', () => ({ sendEmail: jest.fn(async () => ({ success: true })) }));
const { sendEmail } = require('../services/email.service');
const Invoice = require('../models/invoice.model');
const Lease = require('../models/lease.model');
const bills = require('../services/invoice.service');
const { runDailyMaintenance } = require('../jobs/billing.scheduler');
const { makeUser, makeProperty, makeLease } = require('./helpers/factories');

const at = (month, day) => new Date(2027, month, day, 7);
let db, lease, tenant;
beforeAll(async () => {
  db = await MongoMemoryServer.create(); await mongoose.connect(db.getUri()); await Invoice.init();
  const landlord = await makeUser('landlord'); ({ user: tenant } = await makeUser('tenant'));
  const home = await makeProperty(landlord.user._id);
  lease = await makeLease(tenant._id, home._id, landlord.user._id);
  await Lease.updateOne({ _id: lease._id }, { $set: { startDate: new Date(2026, 11, 1), endDate: new Date(2027, 11, 1), status: 'active', 'terms.rentAmount': 30000, 'terms.rentDueDate': 5, 'terms.lateFeePercentage': 10 } });
  lease = await Lease.findById(lease._id);
});
afterAll(async () => { await mongoose.disconnect(); await db.stop(); });
beforeEach(async () => { await Invoice.deleteMany({}); });

const sent = () => sendEmail.mock.calls.filter(([to]) => to === tenant.email).map(([, , template, data]) => ({ template, ...data }));
const february = async (paid = 0) => {
  const { invoice } = await Invoice.generateForLease(lease, at(1, 1)); await bills.issueInvoice(invoice._id);
  if (paid) await bills.settleForPayment({ invoiceId: invoice._id, payment: { _id: new mongoose.Types.ObjectId(), amount: paid } });
  sendEmail.mockClear();
};

it('reminds once before the due date, with what is left after a part payment', async () => {
  await february(12000);
  await runDailyMaintenance(at(1, 3)); await runDailyMaintenance(at(1, 4));
  expect(sent()).toEqual([expect.objectContaining({ template: 'rent-reminder', amount: '18,000' })]);
});

it('says nothing on the due date and gives the right figures the day after', async () => {
  await february(12000);
  await runDailyMaintenance(at(1, 5)); expect(sent()).toEqual([]);
  await runDailyMaintenance(at(1, 6)); await runDailyMaintenance(at(1, 7));
  expect(sent()).toEqual([expect.objectContaining({ template: 'rent-overdue', amount: '18,000', lateFee: '3,000', totalAmount: '21,000', daysOverdue: 1 })]);
});

it('never chases a bill that is paid', async () => {
  await february(30000);
  for (const day of [3, 5, 6, 12]) await runDailyMaintenance(at(1, day));
  expect(sent()).toEqual([]);
});
