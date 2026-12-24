/**
 * One-off repair: rent that was carried onto a newer bill while the old bill
 * stayed open, so the same debt was counted twice.
 *
 * New bills no longer do this (see takeOverLastBill in invoice.service.js).
 * This closes the old bills that were already in the database.
 *
 * Usage:
 *   node scripts/close-carried-bills.js            # only report (default)
 *   node scripts/close-carried-bills.js --apply    # write the changes
 */
const Invoice = require('../models/invoice.model');

const OPEN = ['issued', 'sent', 'overdue', 'partially_paid'];
const left = (i) => (i.total || 0) - (i.amountPaid || 0);

// Returns one row for each bill that counts an older debt a second time.
const closeCarriedBills = async ({ apply = false } = {}) => {
  const { takeOverLastBill } = require('../services/invoice.service');
  const found = [];
  const bills = await Invoice.find({ status: { $nin: ['draft', 'void'] }, 'lineItems.description': /^Balance brought forward \(/ }).sort({ 'periodCovered.from': 1 });
  for (const bill of bills) {
    const prior = await Invoice.billBefore(bill.lease, bill.periodCovered.from);
    if (!prior || prior.carriedTo) continue;
    const carried = bill.lineItems.find((li) => Invoice.isCarried(li)).amount;
    const paid = bill.status === 'paid';
    // Nothing is counted twice if the newer bill is settled and so is the old one.
    if (paid ? !OPEN.includes(prior.status) : !OPEN.includes(prior.status) && left(prior) === carried) continue;
    found.push({ bill: bill.invoiceNumber, old: prior.invoiceNumber, carried, stillOnOld: Math.max(0, left(prior)) });
    if (!apply) continue;
    if (paid) {
      await Invoice.updateOne({ _id: prior._id, amountPaid: prior.amountPaid }, { $set: { status: 'void', carriedTo: bill._id } });
    } else {
      await takeOverLastBill(bill);
      await bill.save();
      if (left(bill) <= 0) await Invoice.updateOne({ _id: bill._id }, { $set: { status: 'paid', paidAt: new Date() } });
    }
  }
  return found;
};

module.exports = { closeCarriedBills };

if (require.main === module) {
  require('dotenv').config();
  const mongoose = require('mongoose');
  const { connectWithRetry } = require('../config/database');
  const apply = process.argv.includes('--apply');
  (async () => {
    await connectWithRetry();
    const rows = await closeCarriedBills({ apply });
    for (const r of rows) console.log(`${r.bill}: carries KSh ${r.carried.toLocaleString('en-KE')} from ${r.old}, which still shows KSh ${r.stillOnOld.toLocaleString('en-KE')} owed`);
    console.log(`${rows.length} bill(s) ${apply ? 'repaired' : 'counted twice. Nothing changed; pass --apply to repair them'}.`);
    await mongoose.disconnect();
  })().catch((err) => { console.error(err.message); process.exit(1); });
}
