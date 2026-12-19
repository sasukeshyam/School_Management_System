const { dayString, round2 } = require('./feeReportUtils');

const fail = (msg, statusCode = 400) => Object.assign(new Error(msg), { statusCode });

// Indian financial year (April - March) of an instant, as seen in the school's timezone
// e.g. 16 Oct 2026 -> '2026-27', 31 Mar 2027 -> '2026-27', 1 Apr 2027 -> '2027-28'
const fiscalYearLabel = (date, timeZone) => {
  const [y, m] = dayString(date, timeZone).split('-').map(Number);
  const start = m >= 4 ? y : y - 1;
  return `${start}-${String((start + 1) % 100).padStart(2, '0')}`;
};

const formatReceiptNo = (fy, seq) => `${fy}/${String(seq).padStart(4, '0')}`;

// 'July 2026' for a date, as seen in the school's timezone ('' when there is no date)
const monthYearLabel = (date, timeZone) => {
  if (!date) return '';
  const d = new Date(date);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone }).format(d);
};

const NOT_PAYABLE = ['paid', 'waived', 'cancelled', 'carried_forward'];

// Validates the requested lines against the fees' real balances and works out, per line,
// what is payable, what is being paid, the new status and the payment type.
// Pure: no database access. `assigns` are the fee assignments, `paidByAssign` maps
// String(assignId) -> amount already collected.
const planReceiptLines = ({ lines, assigns, paidByAssign = {}, studentId }) => {
  if (!Array.isArray(lines) || lines.length === 0) throw fail('Add at least one fee to collect');
  if (lines.length > 50) throw fail('A receipt can have at most 50 fee lines');

  const byId = new Map(assigns.map((a) => [String(a._id), a]));
  const seen = new Set();
  const items = [];

  for (const line of lines) {
    const id = String(line?.fee_assign_id || '');
    if (seen.has(id)) throw fail('The same fee appears twice on this receipt');
    seen.add(id);

    const a = byId.get(id);
    if (!a) throw fail('One of the selected fees was not found', 404);
    const head = a.fee_master_id?.fee_type_id?.name || 'Fee';

    if (String(a.student_id?._id ?? a.student_id) !== String(studentId)) {
      throw fail(`${head} belongs to a different student`);
    }
    if (a.status === 'paid') throw fail(`${head} is already fully paid`);
    if (NOT_PAYABLE.includes(a.status)) throw fail(`${head} can no longer be collected`);

    const raw    = Number(line.amount);
    const amount = round2(raw);
    if (!Number.isFinite(raw) || amount <= 0) throw fail(`Enter an amount greater than 0 for ${head}`);

    const net         = round2((a.amount || 0) - (a.discount || 0) + (a.fine || 0) + (a.carry_forward || 0));
    const alreadyPaid = round2(paidByAssign[id] || 0);
    const payable     = round2(Math.max(0, net - alreadyPaid));
    if (payable <= 0) throw fail(`${head} has no balance due`);
    if (amount > payable + 0.005) throw fail(`${head}: ₹${amount} is more than the balance of ₹${payable}`);

    const clears = amount >= payable - 0.005;
    const noteParts = [];
    if (a.label) noteParts.push(a.label);
    if ((a.carry_forward || 0) > 0) noteParts.push(`incl. previous due ₹${round2(a.carry_forward)}`);
    if ((a.fine || 0) > 0)          noteParts.push(`incl. late fine ₹${round2(a.fine)}`);

    items.push({
      fee_assign_id: a._id,
      head,
      due_date:      a.due_date || null,
      note:          noteParts.join(' · '),
      up_to_month:   String(line.up_to_month || '').trim().slice(0, 40),
      payable,
      paid:          amount,
      already_paid:  alreadyPaid,
      // full = one payment clears the fee, final = clears what was left after earlier payments
      payment_type:  clears ? (alreadyPaid > 0 ? 'final' : 'full') : 'partial',
      new_status:    clears ? 'paid' : 'partial',
    });
  }

  const total_payable = round2(items.reduce((s, i) => s + i.payable, 0));
  const total_paid    = round2(items.reduce((s, i) => s + i.paid, 0));
  return { items, totals: { total_payable, total_paid, total_due: round2(total_payable - total_paid) } };
};

module.exports = { fiscalYearLabel, formatReceiptNo, monthYearLabel, planReceiptLines };
