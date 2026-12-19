const { round2 } = require('./feeReportUtils');

const fail = (msg, statusCode = 400) => Object.assign(new Error(msg), { statusCode });
const MAX_LINES = 50; // a receipt can hold at most this many fee lines
const toPaise = (n) => Math.round(Number(n) * 100);
const time = (d, fallback) => (d ? new Date(d).getTime() : fallback);

// The order a payment is applied: oldest due date first, fees without a due date last,
// then oldest created, then id (so the order is always the same).
const orderFeesForAllocation = (fees) => [...fees].sort((a, b) => {
  const da = time(a.due_date, Infinity), db = time(b.due_date, Infinity);
  if (da !== db) return da < db ? -1 : 1;
  const ca = time(a.created_at, 0), cb = time(b.created_at, 0);
  if (ca !== cb) return ca - cb;
  return String(a._id).localeCompare(String(b._id));
});

// Spreads ONE amount over a student's open fees, oldest first. Works in whole paise so
// nothing drifts. Paying more than the total pending is not allowed.
//   fees: [{ _id, due_date, created_at, balance }]
//   -> { lines: [{ fee_assign_id, amount, due_date }], total_due }
const allocateLumpSum = ({ amount, fees }) => {
  const paid = toPaise(amount);
  if (!Number.isFinite(Number(amount)) || !(paid > 0)) throw fail('Enter an amount greater than 0');

  const ordered = orderFeesForAllocation(fees).filter((f) => toPaise(f.balance) > 0);
  const totalDue = ordered.reduce((s, f) => s + toPaise(f.balance), 0);
  if (totalDue === 0) throw fail('This student has no pending fees');
  if (paid > totalDue) {
    throw fail(`₹${round2(paid / 100)} is more than the total pending of ₹${round2(totalDue / 100)}`);
  }

  const lines = [];
  let left = paid;
  for (const f of ordered) {
    if (left <= 0) break;
    const pay = Math.min(left, toPaise(f.balance));
    lines.push({ fee_assign_id: f._id, amount: pay / 100, due_date: f.due_date || null });
    left -= pay;
  }
  if (lines.length > MAX_LINES) {
    throw fail(`This payment would settle more than ${MAX_LINES} fees. Collect part of it first, then the rest.`);
  }
  return { lines, total_due: totalDue / 100 };
};

module.exports = { orderFeesForAllocation, allocateLumpSum };
