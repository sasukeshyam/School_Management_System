// Finds fees marked "carried_forward" that no newer fee actually took over, and restores them.
// Dry run by default (changes nothing):   node scripts/repairCarryForward.js
// Apply the fixes:                        node scripts/repairCarryForward.js --apply
require('dotenv').config();
const mongoose = require('mongoose');
const { FeeAssign, FeeCollect } = require('../src/models/Fee');

(async () => {
  const apply = process.argv.includes('--apply');
  await mongoose.connect(process.env.MONGO_URI);
  
  const carried = await FeeAssign.find({ status: 'carried_forward' }).lean();
  const takenOver = new Set(
    (await FeeAssign.find({ previous_assign_id: { $in: carried.map((a) => a._id) } }).select('previous_assign_id').lean())
      .map((a) => String(a.previous_assign_id))
  );
  const orphans = carried.filter((a) => !takenOver.has(String(a._id)));

  console.log(`${carried.length} fee(s) are marked carried_forward; ${orphans.length} were never taken over by a newer fee.`);
  let fixed = 0;
  for (const a of orphans) {
    const paidAgg = await FeeCollect.aggregate([{ $match: { fee_assign_id: a._id } }, { $group: { _id: null, t: { $sum: '$amount_paid' } } }]);
    const paid = paidAgg[0]?.t || 0;
    const net = (a.amount || 0) - (a.discount || 0) + (a.fine || 0) + (a.carry_forward || 0);
    const balance = Math.max(0, Math.round((net - paid) * 100) / 100);
    const status = balance <= 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid';
    console.log(`  fee ${a._id}  student ${a.student_id}  net ${net}  paid ${paid}  balance ${balance}  ->  ${status}`);
    if (apply) { await FeeAssign.updateOne({ _id: a._id }, { $set: { status } }); fixed++; }
  }
  console.log(apply ? `Restored ${fixed} fee(s).` : 'Dry run only. Run again with --apply to restore them.');
  await mongoose.disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
