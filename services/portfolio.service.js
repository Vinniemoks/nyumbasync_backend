// The numbers behind a landlord's, agent's or manager's dashboard, worked out
// from units, leases, invoices, payments and repairs.
const Property = require('../models/property.model');
const Lease = require('../models/lease.model');
const Invoice = require('../models/invoice.model');
const Payment = require('../models/payment.model');
const Maintenance = require('../models/maintenance.model');
const { visibleTo } = require('../utils/property-access');
const { isLate } = require('../utils/due');

const SETTLED = ['completed', 'verified'];
const DEAD = ['void', 'draft'];
const monthStart = (d, back = 0) => new Date(d.getFullYear(), d.getMonth() - back, 1);
const key = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const sum = (list, pick) => list.reduce((n, x) => n + (Number(pick(x)) || 0), 0);
const parse = (value, fallback) => { const d = value ? new Date(value) : null; return d && !Number.isNaN(d.getTime()) ? d : fallback; };

exports.summary = async (user, query = {}) => {
  const now = new Date();
  const from = parse(query.startDate, monthStart(now, 5));
  const to = parse(query.endDate, now);
  const properties = await Property.find(visibleTo(user)).select('title address houses rent status currentTenant type');
  const ids = properties.map((p) => p._id);
  const [leases, invoices, payments, repairs] = await Promise.all([
    Lease.find({ property: { $in: ids }, status: 'active' }).select('property unit terms endDate tenant'),
    Invoice.find({ property: { $in: ids }, status: { $nin: DEAD } }).select('property total amountPaid status dueDate periodCovered'),
    Payment.find({ property: { $in: ids }, status: { $in: SETTLED }, paymentDate: { $gte: from, $lte: to } }).select('property amount paymentDate accountingCode'),
    Maintenance.find({ property: { $in: ids } }).select('property status cost completedAt'),
  ]);

  const buildings = properties.map((p) => {
    const mine = (list) => list.filter((x) => String(x.property) === String(p._id));
    const units = p.houses?.length || 1;
    const leased = mine(leases);
    const marked = (p.houses || []).filter((h) => h.status === 'occupied').length;
    const occupied = Math.min(units, Math.max(marked, leased.length, !p.houses?.length && (p.status === 'occupied' || p.currentTenant?.tenantId) ? 1 : 0));
    const owed = mine(invoices);
    return {
      id: p._id, title: p.title, area: p.address?.area, type: p.type, units, occupied, vacant: units - occupied,
      expected: sum(leased, (l) => l.terms?.rentAmount),
      collected: sum(mine(payments).filter((x) => x.paymentDate >= monthStart(now)), (x) => x.amount),
      outstanding: sum(owed, (i) => Math.max(0, (i.total || 0) - (i.amountPaid || 0)) * (i.status === 'paid' ? 0 : 1)),
      openRepairs: mine(repairs).filter((r) => !['completed', 'cancelled'].includes(r.status)).length,
    };
  });

  const months = [];
  for (let d = monthStart(from); d <= to && months.length < 36; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) months.push({ month: key(d), collected: 0, repairs: 0 });
  const at = new Map(months.map((m) => [m.month, m]));
  for (const p of payments) { const m = at.get(key(p.paymentDate)); if (m) m.collected += p.amount; }
  const spent = repairs.filter((r) => r.cost && r.completedAt >= from && r.completedAt <= to);
  for (const r of spent) { const m = at.get(key(r.completedAt)); if (m) m.repairs += r.cost; }

  const total = (field) => sum(buildings, (b) => b[field]);
  const units = total('units');
  const occupied = total('occupied');
  const soon = new Date(now.getTime() + 60 * 24 * 3600 * 1000);
  return {
    period: { from, to },
    totals: {
      properties: buildings.length, units, occupied, vacant: units - occupied, occupancyRate: units ? Math.round((occupied / units) * 100) : 0,
      expected: total('expected'), collected: total('collected'), outstanding: total('outstanding'),
      overdueInvoices: invoices.filter((i) => i.status !== 'paid' && isLate(i.dueDate, now)).length,
      openRepairs: total('openRepairs'), leasesEndingSoon: leases.filter((l) => l.endDate && l.endDate <= soon).length,
      income: sum(payments, (p) => p.amount), expenses: sum(spent, (r) => r.cost),
    },
    months, buildings,
  };
};
