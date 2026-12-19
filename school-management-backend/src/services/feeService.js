const mongoose  = require('mongoose');
const { FeeGroup, FeeType, FeeMaster, FeeAssign, FeeCollect, FeeReceipt, FeeCounter, Transaction } = require('../models/Fee');
const { Student } = require('../models/Student');
const { paginate } = require('../utils/pagination');
const { v4: uuidv4 } = require('uuid');
const User   = require('../models/User');
const School = require('../models/School');
const { dayString, validTimeZone, escapeRegex, eachDay, eachMonth, assertDayRange, round2 } = require('../utils/feeReportUtils');
const { fiscalYearLabel, formatReceiptNo, planReceiptLines, monthYearLabel } = require('../utils/receiptUtils');
const { allocateLumpSum, orderFeesForAllocation } = require('../utils/lumpSum');
const { PAYMENT_METHOD } = require('../constants/enums');

const ObjId = (id) => new mongoose.Types.ObjectId(id);

const genInvoiceNo = async (schoolId) => {
  const y = new Date().getFullYear();
  const n = await FeeAssign.countDocuments({ school_id: schoolId });
  return `INV-${y}-${String(n + 1).padStart(5, '0')}`;
};

// ─── FeeGroup CRUD ────────────────────────────────────────────────────────────
const getGroups = async (schoolId, query) => {
  const { page, limit, skip, sort } = paginate(query);
  const filter = { school_id: schoolId, is_deleted: false };
  if (query.search) filter.name = { $regex: query.search, $options: 'i' };
  const [data, total] = await Promise.all([
    FeeGroup.find(filter).sort(sort).skip(skip).limit(limit),
    FeeGroup.countDocuments(filter),
  ]);
  return { data, total, page, limit };
};
const createGroup = (data, schoolId, userId) => FeeGroup.create({ ...data, school_id: schoolId, created_by: userId });
const updateGroup = (id, data, schoolId) => FeeGroup.findOneAndUpdate({ _id: id, school_id: schoolId }, data, { new: true });
const deleteGroup = (id, schoolId) => FeeGroup.findOneAndUpdate({ _id: id, school_id: schoolId }, { is_deleted: true });

// ─── FeeType CRUD ─────────────────────────────────────────────────────────────
const getTypes = async (schoolId, query) => {
  const { page, limit, skip, sort } = paginate(query);
  const filter = { school_id: schoolId, is_deleted: false };
  const [data, total] = await Promise.all([
    FeeType.find(filter).sort(sort).skip(skip).limit(limit),
    FeeType.countDocuments(filter),
  ]);
  return { data, total, page, limit };
};
const createType = (data, schoolId, userId) => FeeType.create({ ...data, school_id: schoolId, created_by: userId });
const updateType = (id, data, schoolId) => FeeType.findOneAndUpdate({ _id: id, school_id: schoolId }, data, { new: true });
const deleteType = (id, schoolId) => FeeType.findOneAndUpdate({ _id: id, school_id: schoolId }, { is_deleted: true });

// ─── FeeMaster CRUD ───────────────────────────────────────────────────────────
const getMasters = async (schoolId, query) => {
  const { page, limit, skip, sort } = paginate(query);
  const filter = { school_id: schoolId, is_deleted: false };
  if (query.session_id)   filter.session_id   = query.session_id;
  if (query.fee_group_id) filter.fee_group_id = query.fee_group_id;
  const [data, total] = await Promise.all([
    FeeMaster.find(filter)
      .populate('fee_group_id', 'name')
      .populate('fee_type_id', 'name code')
      .populate({ path: 'class_setup_id', populate: ['class_id', 'section_id'] })
      .sort(sort).skip(skip).limit(limit),
    FeeMaster.countDocuments(filter),
  ]);
  return { data, total, page, limit };
};
const createMaster = (data, schoolId, userId) => FeeMaster.create({ ...data, school_id: schoolId, created_by: userId });
const updateMaster = async (id, data, schoolId) => {
  const master = await FeeMaster.findOneAndUpdate(
    { _id: id, school_id: schoolId }, data, { new: true }
  );
  // Auto-sync all UNPAID/OVERDUE assignments — paid ones are NOT touched
  const updateData = {};
  if (data.amount   !== undefined) updateData.amount   = data.amount;
  if (data.due_date !== undefined) updateData.due_date = data.due_date;
  if (Object.keys(updateData).length > 0) {
    await FeeAssign.updateMany(
      { fee_master_id: id, school_id: schoolId, status: { $in: ['unpaid', 'overdue'] } },
      { $set: updateData }
    );
  }
  return master;
};
const deleteMaster = async (id, schoolId) => {
  // Cancel all UNPAID assignments for this master — paid ones stay for records
  await FeeAssign.updateMany(
    { fee_master_id: id, school_id: schoolId, status: { $in: ['unpaid', 'overdue'] } },
    { $set: { status: 'cancelled' } }
  );
  return FeeMaster.findOneAndUpdate({ _id: id, school_id: schoolId }, { is_deleted: true });
};

// ─── Bulk assign fee to students ──────────────────────────────────────────────
const bulkAssign = async (feeMasterId, schoolId, createdBy, studentIds = null, options = {}) => {
  const master = await FeeMaster.findOne({ _id: feeMasterId, school_id: schoolId });
  if (!master) throw Object.assign(new Error('Fee master not found'), { statusCode: 404 });

  let students;
  if (studentIds?.length) {
    students = await Student.find({ _id: { $in: studentIds }, school_id: schoolId });
  } else if (master.class_setup_id) {
    students = await Student.find({ class_setup_id: master.class_setup_id, school_id: schoolId, status: 'active', is_deleted: false });
  } else {
    students = await Student.find({ school_id: schoolId, status: 'active', is_deleted: false });
  }

  if (!students.length) throw Object.assign(new Error('No active students found to assign this fee to'), { statusCode: 400 });

  // EARLIER fees of the same type (never this fee itself): their unpaid balance moves into the new fee
  const earlierMasterIds = options.carry_forward === false ? [] : await FeeMaster.find({
    school_id: schoolId, fee_type_id: master.fee_type_id, _id: { $ne: master._id },
  }).distinct('_id');

  let created = 0;   // new fees made
  let updated = 0;   // students who already had this fee unpaid: amount / due date refreshed
  let skipped = 0;   // students who already have it paid (or cancelled): left alone

  for (const student of students) {
    // 1. This student already has THIS fee: never make a second one (the database forbids it too)
    const existing = await FeeAssign.findOne({ fee_master_id: master._id, student_id: student._id, school_id: schoolId });
    if (existing) {
      if (OPEN_STATUSES.includes(existing.status)) {
        await FeeAssign.findByIdAndUpdate(existing._id, {
          amount:   options.amount || master.amount,
          due_date: options.due_date || master.due_date,
          label:    options.label || existing.label,
        });
        updated++;
      } else {
        skipped++;
      }
      continue;
    }

    // 2. Carry forward the unpaid balance of an earlier fee of the same type
    let carryForward     = 0;
    let previousAssignId = null;
    if (earlierMasterIds.length) {
      const prev = await FeeAssign.findOne({
        student_id: student._id, school_id: schoolId,
        status: { $in: OPEN_STATUSES }, fee_master_id: { $in: earlierMasterIds },
      }).sort({ created_at: -1 });
      if (prev) {
        const paidAgg = await FeeCollect.aggregate([
          { $match: { fee_assign_id: prev._id } },
          { $group: { _id: null, total: { $sum: '$amount_paid' } } },
        ]);
        const net  = (prev.amount || 0) - (prev.discount || 0) + (prev.fine || 0) + (prev.carry_forward || 0);
        const left = round2(Math.max(0, net - (paidAgg[0]?.total || 0)));
        if (left > 0) { carryForward = left; previousAssignId = prev._id; }
      }
    }

    const invoice_no = await genInvoiceNo(schoolId);
    try {
      await FeeAssign.create({
        fee_master_id:       feeMasterId,
        student_id:          student._id,
        school_id:           schoolId,
        amount:              options.amount || master.amount,
        due_date:            options.due_date || master.due_date,
        status:              'unpaid',
        carry_forward:       carryForward,
        previous_assign_id:  previousAssignId,
        label:               options.label || '',
        invoice_no,
        created_by:          createdBy,
      });
    } catch (err) {
      if (err && err.code === 11000) { skipped++; continue; } // created meanwhile, or an old record holds the slot
      throw err;
    }
    created++;

    // Only now that the new fee exists does the old one stop counting on its own,
    // so a failed create can never make a student's dues disappear
    if (previousAssignId) {
      await FeeAssign.updateOne({ _id: previousAssignId }, { $set: { status: 'carried_forward' } });
    }
  }

  return { assigned: created, updated, skipped };
};

// ─── Edit a single fee assignment ────────────────────────────────────────────
const editAssignment = async (assignId, data, schoolId) => {
  const assign = await FeeAssign.findOne({ _id: assignId, school_id: schoolId });
  if (!assign) throw Object.assign(new Error('Assignment not found'), { statusCode: 404 });
  if (assign.status === 'paid') throw Object.assign(new Error('Cannot edit a paid fee'), { statusCode: 400 });

  const allowed = ['amount', 'discount', 'fine', 'due_date', 'label', 'carry_forward'];
  allowed.forEach(field => {
    if (data[field] !== undefined) assign[field] = data[field];
  });

  await assign.save();
  return assign;
};

// ─── Shared helpers for search & reports ──────────────────────────────────────
const HIDDEN_FEE_STATUSES = ['cancelled', 'carried_forward'];

const castId = (value, label) => {
  if (!mongoose.isValidObjectId(value)) {
    throw Object.assign(new Error(`Invalid ${label}`), { statusCode: 400 });
  }
  return ObjId(value);
};

const getSchoolTz = async (schoolId) => {
  const school = await School.findById(schoolId).select('timezone').lean();
  return school?.timezone && validTimeZone(school.timezone) ? school.timezone : 'Asia/Kolkata';
};

// Student ids matching a free-text search and/or a class. null = no restriction.
const resolveStudentIds = async (schoolId, { search, class_setup_id }) => {
  const text = (search || '').trim();
  if (!text && !class_setup_id) return null;

  const filter = { school_id: schoolId, is_deleted: false };
  if (class_setup_id) filter.class_setup_id = castId(class_setup_id, 'class_setup_id');

  if (text) {
    const rx = new RegExp(escapeRegex(text), 'i');
    const userIds = await User.find({
      school_id: schoolId,
      $or: [{ name: rx }, { email: rx }, { phone: rx }],
    }).distinct('_id');
    filter.$or = [{ user_id: { $in: userIds } }, { admission_no: rx }, { roll_number: rx }];
  }
  return Student.find(filter).distinct('_id');
};

// Fee-assignment ids for a student / class / search / fee-type filter. null = no restriction.
const resolveAssignIds = async (schoolId, query) => {
  const { search, class_setup_id, fee_type_id, student_id } = query;
  if (!(search || '').trim() && !class_setup_id && !fee_type_id && !student_id) return null;

  const filter = { school_id: schoolId };
  if (student_id) {
    filter.student_id = castId(student_id, 'student_id');
  } else {
    const studentIds = await resolveStudentIds(schoolId, query);
    if (studentIds) filter.student_id = { $in: studentIds };
  }
  if (fee_type_id) {
    const masterIds = await FeeMaster.find({
      school_id: schoolId, fee_type_id: castId(fee_type_id, 'fee_type_id'),
    }).distinct('_id');
    filter.fee_master_id = { $in: masterIds };
  }
  return FeeAssign.find(filter).distinct('_id');
};

// Pipeline stages selecting payments by calendar day (in the school's timezone),
// method, type and optionally student / class / fee type.
const paymentBase = async (schoolId, query, tz) => {
  let { from, to } = query;
  if (from || to) { from = from || to; to = to || from; }
  assertDayRange(from, to);

  const match = { school_id: ObjId(schoolId) };
  if (query.payment_method) match.payment_method = String(query.payment_method);
  if (query.payment_type)   match.payment_type   = String(query.payment_type);

  if (from && to) {
    // Loose bounds so the paid_date index is used; the exact day test happens below.
    const lo = new Date(`${from}T00:00:00.000Z`); lo.setUTCDate(lo.getUTCDate() - 1);
    const hi = new Date(`${to}T00:00:00.000Z`);   hi.setUTCDate(hi.getUTCDate() + 2);
    match.paid_date = { $gte: lo, $lt: hi };
  }

  const assignIds = await resolveAssignIds(schoolId, query);
  if (assignIds) match.fee_assign_id = { $in: assignIds };

  const stages = [
    { $match: match },
    { $addFields: { day: { $dateToString: { format: '%Y-%m-%d', date: '$paid_date', timezone: tz } } } },
  ];
  if (from && to) stages.push({ $match: { day: { $gte: from, $lte: to } } });
  return stages;
};

// ─── Get fee assignments (search + filters + totals over ALL matches) ─────────
const getAssignments = async (schoolId, query) => {
  const { page, limit, skip } = paginate(query);

  const filter = { school_id: ObjId(schoolId) };
  filter.status = query.status || { $nin: HIDDEN_FEE_STATUSES };
  if (query.fee_master_id) filter.fee_master_id = castId(query.fee_master_id, 'fee_master_id');
  if (query.fee_type_id) {
    const masterIds = await FeeMaster.find({
      school_id: schoolId, fee_type_id: castId(query.fee_type_id, 'fee_type_id'),
    }).distinct('_id');
    filter.fee_master_id = { $in: masterIds };
  }
  if (query.student_id) {
    filter.student_id = castId(query.student_id, 'student_id');
  } else {
    const studentIds = await resolveStudentIds(schoolId, query);
    if (studentIds) filter.student_id = { $in: studentIds };
  }

  const [rows, total, summaryAgg] = await Promise.all([
    FeeAssign.find(filter)
      .populate({ path: 'student_id', populate: [
        { path: 'user_id', select: 'name email phone' },
        { path: 'class_setup_id', populate: ['class_id', 'section_id'] },
      ] })
      .populate({ path: 'fee_master_id', populate: ['fee_group_id', 'fee_type_id'] })
      .sort({ due_date: 1, _id: 1 }).skip(skip).limit(limit),
    FeeAssign.countDocuments(filter),
    FeeAssign.aggregate([
      { $match: filter },
      { $addFields: {
        net: { $add: [
          { $subtract: ['$amount', { $ifNull: ['$discount', 0] }] },
          { $ifNull: ['$fine', 0] },
          { $ifNull: ['$carry_forward', 0] },
        ] },
      } },
      { $lookup: { from: FeeCollect.collection.name, localField: '_id', foreignField: 'fee_assign_id', as: 'pays' } },
      { $addFields: { paid: { $sum: '$pays.amount_paid' } } },
      { $group: {
        _id: null,
        records:    { $sum: 1 },
        total:      { $sum: '$net' },
        paid:       { $sum: '$paid' },
        balance:    { $sum: { $max: [0, { $subtract: ['$net', '$paid'] }] } },
        paid_count: { $sum: { $cond: [{ $eq: ['$status', 'paid'] }, 1, 0] } },
      } },
    ]),
  ]);

  // One query for this page's payments instead of one per row
  const ids  = rows.map((r) => r._id);
  const pays = ids.length
    ? await FeeCollect.find({ fee_assign_id: { $in: ids } }).sort({ paid_date: -1 }).lean()
    : [];
  const byAssign = new Map();
  for (const p of pays) {
    const key = String(p.fee_assign_id);
    if (!byAssign.has(key)) byAssign.set(key, []);
    byAssign.get(key).push(p);
  }

  const data = rows.map((a) => {
    const payments  = byAssign.get(String(a._id)) || [];
    const totalPaid = payments.reduce((s, p) => s + p.amount_paid, 0);
    const netAmount = a.amount - (a.discount || 0) + (a.fine || 0) + (a.carry_forward || 0);
    return {
      ...a.toObject(),
      payments,
      total_paid: totalPaid,
      net_amount: netAmount,
      balance:    Math.max(0, netAmount - totalPaid),
    };
  });

  const s = summaryAgg[0] || {};
  return {
    data, total, page, limit,
    summary: {
      records:       s.records || 0,
      total_amount:  round2(s.total),
      total_paid:    round2(s.paid),
      total_balance: round2(s.balance),
      paid_count:    s.paid_count || 0,
    },
  };
};

// ─── Collect fee payment (receipts) ───────────────────────────────────────────
const httpError = (msg, statusCode = 400) => Object.assign(new Error(msg), { statusCode });

// One gap-free sequence per school per financial year: 2026-27/0001, 0002, ...
const nextReceiptNo = async (schoolId, date, tz, session) => {
  const fy  = fiscalYearLabel(date, tz);
  const doc = await FeeCounter.findOneAndUpdate(
    { _id: `receipt:${schoolId}:${fy}` },
    { $inc: { seq: 1 } },
    { upsert: true, new: true, session }
  );
  return { fy_label: fy, seq: doc.seq, receipt_no: formatReceiptNo(fy, doc.seq) };
};

const OPEN_STATUSES = ['unpaid', 'partial', 'overdue'];

// Everything a student still owes: every open fee of every type, with its balance
// (net amount minus what was paid), in the order a payment will be applied (oldest due first).
const loadOpenFees = async (studentId, schoolId, session = null) => {
  const q = FeeAssign.find({ school_id: schoolId, student_id: studentId, status: { $in: OPEN_STATUSES } })
    .populate({ path: 'fee_master_id', populate: [{ path: 'fee_type_id', select: 'name' }, { path: 'fee_group_id', select: 'name' }] });
  if (session) q.session(session);
  const assigns = await q;

  const ids = assigns.map((a) => a._id);
  const agg = FeeCollect.aggregate([
    { $match: { fee_assign_id: { $in: ids } } },
    { $group: { _id: '$fee_assign_id', total: { $sum: '$amount_paid' } } },
  ]);
  if (session) agg.session(session);
  const paidRows = await agg;
  const paidByAssign = Object.fromEntries(paidRows.map((r) => [String(r._id), r.total]));

  const fees = assigns.map((a) => {
    const net  = round2((a.amount || 0) - (a.discount || 0) + (a.fine || 0) + (a.carry_forward || 0));
    const paid = round2(paidByAssign[String(a._id)] || 0);
    return {
      _id: a._id,
      head: a.fee_master_id?.fee_type_id?.name || 'Fee',
      group: a.fee_master_id?.fee_group_id?.name || '',
      label: a.label || '',
      status: a.status,
      due_date: a.due_date || null,
      created_at: a.created_at,
      carry_forward: a.carry_forward || 0,
      fine: a.fine || 0,
      net, paid,
      balance: round2(Math.max(0, net - paid)),
    };
  }).filter((f) => f.balance > 0);

  return { assigns, paidByAssign, fees: orderFeesForAllocation(fees) };
};

// What the collection counter shows for a student: one total plus the fees under it
const getStudentDues = async (studentId, schoolId) => {
  const sid = castId(studentId, 'student');
  const student = await Student.findOne({ _id: sid, school_id: schoolId })
    .populate({ path: 'user_id', select: 'name phone' })
    .populate({ path: 'class_setup_id', populate: ['class_id', 'section_id'] })
    .lean();
  if (!student) throw httpError('Student not found', 404);

  const { fees } = await loadOpenFees(sid, schoolId);
  return {
    student: {
      _id: student._id,
      name: student.user_id?.name || '',
      phone: student.user_id?.phone || '',
      admission_no: student.admission_no || '',
      roll_number: student.roll_number || '',
      class_name: student.class_setup_id?.class_id?.name || '',
      section_name: student.class_setup_id?.section_id?.name || '',
    },
    total_pending: round2(fees.reduce((s, f) => s + f.balance, 0)),
    count: fees.length,
    fees,
  };
};

const saveReceipt = async ({ studentId, lines, lump, payment, method, schoolId, collectedBy, tz, paidAt, session }) => {
  const student = await Student.findOne({ _id: studentId, school_id: schoolId })
    .populate({ path: 'user_id', select: 'name' })
    .populate({ path: 'class_setup_id', populate: ['class_id', 'section_id'] })
    .populate({ path: 'session_id', select: 'name' })
    .session(session);
  if (!student) throw httpError('Student not found', 404);

  // everything the student owes right now (also gives the "dues before this payment" figure)
  const open       = await loadOpenFees(studentId, schoolId, session);
  const duesBefore = round2(open.fees.reduce((s, f) => s + f.balance, 0));

  let useLines = lines;
  let assigns, paidByAssign;
  if (lump) {
    // "pay an amount": spread it over the open fees, oldest due date first
    const alloc = allocateLumpSum({ amount: lump.amount, fees: open.fees });
    useLines = alloc.lines.map((l) => ({ ...l, up_to_month: monthYearLabel(l.due_date, tz) }));
    assigns = open.assigns;
    paidByAssign = open.paidByAssign;
  } else {
    // "choose fees": exactly the fees the clerk ticked
    const ids = (Array.isArray(lines) ? lines : [])
      .map((l) => l && l.fee_assign_id)
      .filter((v) => mongoose.isValidObjectId(v))
      .map(ObjId);
    assigns = await FeeAssign.find({ _id: { $in: ids }, school_id: schoolId })
      .populate({ path: 'fee_master_id', populate: { path: 'fee_type_id', select: 'name' } })
      .session(session);
    const paidRows = await FeeCollect.aggregate([
      { $match: { fee_assign_id: { $in: ids } } },
      { $group: { _id: '$fee_assign_id', total: { $sum: '$amount_paid' } } },
    ]).session(session);
    paidByAssign = Object.fromEntries(paidRows.map((r) => [String(r._id), r.total]));
  }

  const { items, totals } = planReceiptLines({ lines: useLines, assigns, paidByAssign, studentId });

  const { fy_label, seq, receipt_no } = await nextReceiptNo(schoolId, paidAt, tz, session);
  const receiptId  = new mongoose.Types.ObjectId();
  const collectIds = items.map(() => new mongoose.Types.ObjectId());
  const reference  = payment.transaction_id ? String(payment.transaction_id).trim() : '';
  const txnId      = reference || uuidv4();
  const cls        = student.class_setup_id;

  const [receipt] = await FeeReceipt.create([{
    _id: receiptId, school_id: schoolId, receipt_no, fy_label, seq,
    student_id: student._id,
    student: {
      name:         student.user_id?.name || '',
      admission_no: student.admission_no  || '',
      roll_number:  student.roll_number   || '',
      class_name:   cls?.class_id?.name   || '',
      section_name: cls?.section_id?.name || '',
      session_name: student.session_id?.name || '',
    },
    lines: items.map((it, i) => ({
      fee_assign_id: it.fee_assign_id, fee_collect_id: collectIds[i],
      head: it.head, up_to_month: it.up_to_month, note: it.note,
      due_date: it.due_date, payable: it.payable, paid: it.paid,
    })),
    total_payable: totals.total_payable, total_paid: totals.total_paid, total_due: totals.total_due,
    dues_before: duesBefore, dues_after: round2(Math.max(0, duesBefore - totals.total_paid)),
    payment_method: method, transaction_id: txnId, note: payment.note,
    paid_date: paidAt, collected_by: collectedBy, created_by: collectedBy,
  }], { session });

  // insertMany skips the per-document save hook; statuses are set explicitly just below
  await FeeCollect.insertMany(items.map((it, i) => ({
    _id: collectIds[i], school_id: schoolId, fee_assign_id: it.fee_assign_id,
    amount_paid: it.paid, paid_date: paidAt, payment_method: method,
    transaction_id: txnId, receipt_no, receipt_id: receiptId, note: payment.note,
    collected_by: collectedBy, gateway: payment.gateway || 'manual',
    payment_type: it.payment_type, created_by: collectedBy,
  })), { session });

  // last_payment_at changes on every payment, so two clerks collecting the same fee at the
  // same moment conflict; the loser retries and sees the new balance instead of overpaying
  await FeeAssign.bulkWrite(items.map((it) => ({
    updateOne: { filter: { _id: it.fee_assign_id }, update: { $set: { status: it.new_status, last_payment_at: paidAt } } },
  })), { session });

  await Transaction.create([{
    school_id: schoolId, type: 'income', description: `Fee receipt ${receipt_no}`,
    amount: totals.total_paid, date: paidAt, reference: receipt_no, category: 'fee', created_by: collectedBy,
  }], { session });

  return { receipt: receipt.toObject(), receipt_no, totals, items };
};

// Collects one or more fee heads for ONE student and issues ONE receipt.
// Receipt number, receipt, payments, fee statuses and the ledger entry are saved in a single
// transaction, so a failure leaves nothing half-written.
const collectReceipt = async ({ studentId, lines, lump, payment = {}, schoolId, collectedBy }) => {
  if (!mongoose.isValidObjectId(studentId)) throw httpError('Invalid student', 400);
  const method = payment.payment_method || 'cash';
  if (!PAYMENT_METHOD.includes(method)) {
    throw httpError(`Payment method must be one of: ${PAYMENT_METHOD.join(', ')}`);
  }

  const tz     = await getSchoolTz(schoolId);
  const paidAt = new Date(); // receipts are always dated by the server clock

  // collections and indexes must exist before they are used inside a transaction
  await Promise.all([FeeReceipt.init(), FeeCounter.init()]);

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await saveReceipt({ studentId, lines, lump, payment, method, schoolId, collectedBy, tz, paidAt, session });
    });
    return result;
  } catch (err) {
    if (/Transaction numbers are only allowed|replica set/i.test(err.message || '')) {
      throw httpError('Receipts need MongoDB transactions, which require a replica set (MongoDB Atlas has one).', 500);
    }
    throw err;
  } finally {
    await session.endSession();
  }
};

// Single-fee collection (the old Collect popup and online payments). Same numbering and
// receipt record as the multi-fee path; the response keeps its previous shape.
const collectFee = async (feeAssignId, paymentData, schoolId, collectedBy) => {
  if (!mongoose.isValidObjectId(feeAssignId)) throw httpError('Fee assignment not found', 404);
  const assign = await FeeAssign.findOne({ _id: feeAssignId, school_id: schoolId }).select('student_id');
  if (!assign) throw httpError('Fee assignment not found', 404);

  const r = await collectReceipt({
    studentId: assign.student_id,
    lines: [{ fee_assign_id: feeAssignId, amount: paymentData.amount_paid }],
    payment: {
      payment_method: paymentData.payment_method,
      transaction_id: paymentData.transaction_id,
      note:           paymentData.note,
      gateway:        paymentData.gateway,
    },
    schoolId, collectedBy,
  });

  const item = r.items[0];
  const [updatedAssign, collection] = await Promise.all([
    FeeAssign.findById(feeAssignId)
      .populate({ path: 'student_id', populate: { path: 'user_id', select: 'name email' } })
      .populate({ path: 'fee_master_id', populate: ['fee_group_id', 'fee_type_id'] }),
    FeeCollect.findOne({ receipt_id: r.receipt._id }),
  ]);

  return {
    collection, assign: updatedAssign,
    receipt_no: r.receipt_no, receipt_id: r.receipt._id,
    balance: round2(Math.max(0, item.payable - item.paid)),
  };
};

// Staff (fees.collect) can open any receipt of their school; a student only their own.
// Anything else answers "not found" so receipt ids can't be probed.
const getReceipt = async (id, schoolId, { staff, userId }) => {
  if (!mongoose.isValidObjectId(id)) throw httpError('Receipt not found', 404);
  const receipt = await FeeReceipt.findOne({ _id: id, school_id: schoolId })
    .populate('collected_by', 'name')
    .lean();
  if (!receipt) throw httpError('Receipt not found', 404);
  if (!staff) {
    const mine = await Student.exists({ _id: receipt.student_id, user_id: userId });
    if (!mine) throw httpError('Receipt not found', 404);
  }
  return receipt;
};

// ─── Student picker for the collection counter ────────────────────────────────
// Search by name, phone, email, admission no or roll no (optionally within a class)
// and see what each student currently owes.
const searchFeeStudents = async (schoolId, query) => {
  const limit = Math.min(Math.max(parseInt(query.limit, 10) || 10, 1), 25);
  if (!(query.search || '').trim() && !query.class_setup_id) return [];

  const ids      = await resolveStudentIds(schoolId, query);
  const students = await Student.find({ _id: { $in: ids }, school_id: schoolId })
    .populate({ path: 'user_id', select: 'name email phone' })
    .populate({ path: 'class_setup_id', populate: ['class_id', 'section_id'] })
    .sort({ roll_number: 1, admission_no: 1 })
    .limit(limit)
    .lean();

  const sids = students.map((s) => s._id);
  const pending = sids.length ? await FeeAssign.aggregate([
    { $match: { school_id: ObjId(schoolId), student_id: { $in: sids }, status: { $in: ['unpaid', 'partial', 'overdue'] } } },
    { $addFields: { net: { $add: [
      { $subtract: ['$amount', { $ifNull: ['$discount', 0] }] },
      { $ifNull: ['$fine', 0] },
      { $ifNull: ['$carry_forward', 0] },
    ] } } },
    { $lookup: { from: FeeCollect.collection.name, localField: '_id', foreignField: 'fee_assign_id', as: 'pays' } },
    { $addFields: { bal: { $max: [0, { $subtract: ['$net', { $sum: '$pays.amount_paid' }] }] } } },
    { $match: { bal: { $gt: 0 } } },
    { $group: { _id: '$student_id', count: { $sum: 1 }, balance: { $sum: '$bal' } } },
  ]) : [];
  const byStudent = new Map(pending.map((p) => [String(p._id), p]));

  return students.map((s) => {
    const p = byStudent.get(String(s._id));
    return {
      _id:             s._id,
      name:            s.user_id?.name  || '',
      email:           s.user_id?.email || '',
      phone:           s.user_id?.phone || '',
      admission_no:    s.admission_no || '',
      roll_number:     s.roll_number  || '',
      class_name:      s.class_setup_id?.class_id?.name   || '',
      section_name:    s.class_setup_id?.section_id?.name || '',
      pending_count:   p?.count || 0,
      pending_balance: round2(p?.balance || 0),
    };
  });
};

// ─── Count a print, so every print after the first can be marked DUPLICATE ────
const markReceiptPrinted = async (id, schoolId, access) => {
  await getReceipt(id, schoolId, access); // same access rules as viewing (404 if not allowed)
  return FeeReceipt.findOneAndUpdate(
    { _id: id, school_id: schoolId },
    { $inc: { print_count: 1 }, $set: { last_printed_at: new Date() } },
    { new: true }
  ).select('print_count last_printed_at').lean();
};

// ─── Payment history (admin) — date range, method, type, class, search ───────
const getPayments = async (schoolId, query) => {
  const { page, limit, skip } = paginate(query);
  const tz   = await getSchoolTz(schoolId);
  const base = await paymentBase(schoolId, query, tz);

  const [rows, counted] = await Promise.all([
    FeeCollect.aggregate([...base, { $sort: { paid_date: -1, _id: -1 } }, { $skip: skip }, { $limit: limit }]),
    FeeCollect.aggregate([...base, { $count: 'n' }]),
  ]);

  const data = await FeeCollect.populate(rows, [
    { path: 'fee_assign_id', populate: [
      { path: 'student_id', populate: [
        { path: 'user_id', select: 'name email' },
        { path: 'class_setup_id', populate: ['class_id', 'section_id'] },
      ] },
      { path: 'fee_master_id', populate: ['fee_group_id', 'fee_type_id'] },
    ] },
    { path: 'collected_by', select: 'name' },
  ]);

  return { data, total: counted[0]?.n || 0, page, limit };
};

// ─── Collection report: totals, method/type split, day- or month-wise timeline ─
const getCollectionReport = async (schoolId, query) => {
  const tz      = await getSchoolTz(schoolId);
  const groupBy = query.group_by === 'month' ? 'month' : 'day';

  const today = dayString(new Date(), tz);
  const from  = query.from || query.to || today;
  const to    = query.to   || query.from || today;

  const base    = await paymentBase(schoolId, { ...query, from, to }, tz);
  const keyExpr = groupBy === 'month' ? { $substrBytes: ['$day', 0, 7] } : '$day';

  const [r] = await FeeCollect.aggregate([
    ...base,
    { $facet: {
      totals: [{ $group: { _id: null, total: { $sum: '$amount_paid' }, count: { $sum: 1 } } }],
      by_method: [
        { $group: { _id: '$payment_method', total: { $sum: '$amount_paid' }, count: { $sum: 1 } } },
        { $sort: { total: -1 } },
      ],
      by_type: [
        { $group: { _id: { $ifNull: ['$payment_type', 'unspecified'] }, total: { $sum: '$amount_paid' }, count: { $sum: 1 } } },
        { $sort: { total: -1 } },
      ],
      timeline: [
        { $group: { _id: { key: keyExpr, method: '$payment_method' }, total: { $sum: '$amount_paid' }, count: { $sum: 1 } } },
      ],
    } },
  ]);

  // Fold (bucket, method) rows into one row per bucket: { key, total, count, cash, upi, ... }
  const rows = new Map();
  for (const t of r.timeline) {
    const key    = t._id.key;
    const method = t._id.method || 'other';
    const row    = rows.get(key) || { key, total: 0, count: 0 };
    row.total += t.total;
    row.count += t.count;
    row[method] = round2((row[method] || 0) + t.total);
    rows.set(key, row);
  }
  // Include days/months with no collection so gaps are visible
  const keys = groupBy === 'month' ? eachMonth(from, to) : eachDay(from, to);
  const timeline = keys
    ? keys.map((key) => {
        const row = rows.get(key);
        return row ? { ...row, total: round2(row.total) } : { key, total: 0, count: 0 };
      })
    : [...rows.values()].sort((a, b) => a.key.localeCompare(b.key)).map((row) => ({ ...row, total: round2(row.total) }));

  const t = r.totals[0] || { total: 0, count: 0 };
  return {
    range:     { from, to, group_by: groupBy, timezone: tz },
    totals:    { total: round2(t.total), count: t.count, average: t.count ? round2(t.total / t.count) : 0 },
    by_method: r.by_method.map((m) => ({ method: m._id, total: round2(m.total), count: m.count })),
    by_type:   r.by_type.map((m) => ({ type: m._id, total: round2(m.total), count: m.count })),
    timeline,
  };
};

// ─── Today's collection (school's local date) with yesterday / month-to-date ──
const totalsFor = async (schoolId, from, to, tz) => {
  const base = await paymentBase(schoolId, { from, to }, tz);
  const [r] = await FeeCollect.aggregate([
    ...base,
    { $facet: {
      totals: [{ $group: { _id: null, total: { $sum: '$amount_paid' }, count: { $sum: 1 } } }],
      by_method: [
        { $group: { _id: '$payment_method', total: { $sum: '$amount_paid' }, count: { $sum: 1 } } },
        { $sort: { total: -1 } },
      ],
    } },
  ]);
  return {
    total:     round2(r.totals[0]?.total),
    count:     r.totals[0]?.count || 0,
    by_method: r.by_method.map((m) => ({ method: m._id, total: round2(m.total), count: m.count })),
  };
};

const getTodaySummary = async (schoolId) => {
  const tz        = await getSchoolTz(schoolId);
  const now       = new Date();
  const date      = dayString(now, tz);
  const yesterday = dayString(new Date(now.getTime() - 86400000), tz);
  const monthFrom = `${date.slice(0, 7)}-01`;

  const [today, prev, month] = await Promise.all([
    totalsFor(schoolId, date, date, tz),
    totalsFor(schoolId, yesterday, yesterday, tz),
    totalsFor(schoolId, monthFrom, date, tz),
  ]);

  return {
    date, timezone: tz, today,
    yesterday: { total: prev.total,  count: prev.count },
    month:     { total: month.total, count: month.count },
  };
};

// ─── Fee Report ───────────────────────────────────────────────────────────────
const getFeeReport = async (schoolId, query) => {
  const [summary, monthlyCollection, defaulters] = await Promise.all([
    FeeAssign.aggregate([
      { $match: { school_id: ObjId(schoolId) } },
      { $group: { _id: '$status', count: { $sum: 1 }, total_amount: { $sum: '$amount' } } },
    ]),
    FeeCollect.aggregate([
      { $match: { school_id: ObjId(schoolId) } },
      { $group: {
        _id:   { year: { $year: '$paid_date' }, month: { $month: '$paid_date' } },
        total: { $sum: '$amount_paid' },
        count: { $sum: 1 },
      }},
      { $sort: { '_id.year': 1, '_id.month': 1 } },
    ]),
    FeeAssign.find({ school_id: schoolId, status: { $in: ['unpaid', 'partial', 'overdue'] } })
      .populate({ path: 'student_id', populate: [
        { path: 'user_id', select: 'name email phone' },
        { path: 'class_setup_id', populate: ['class_id', 'section_id'] },
      ]})
      .populate({ path: 'fee_master_id', populate: ['fee_group_id', 'fee_type_id'] })
      .sort({ due_date: 1 }).limit(100),
  ]);
  return { summary, monthlyCollection, defaulters };
};

const updateOverdue = async (schoolId) => {
  const result = await FeeAssign.updateMany(
    { school_id: schoolId, status: 'unpaid', due_date: { $lt: new Date() } },
    { $set: { status: 'overdue' } }
  );
  return result.modifiedCount;
};

// ─── Student: get my fees ─────────────────────────────────────────────────────
const getStudentFees = async (studentId, schoolId, query) => {
  const { page, limit, skip } = paginate(query);
  const filter = { student_id: studentId, school_id: schoolId };
  filter.status = query.status || { $nin: HIDDEN_FEE_STATUSES };

  const [assigns, total, summaryAgg] = await Promise.all([
    FeeAssign.find(filter)
      .populate({ path: 'fee_master_id', populate: ['fee_group_id', 'fee_type_id'] })
      .sort({ due_date: 1 }).skip(skip).limit(limit),
    FeeAssign.countDocuments(filter),
    FeeAssign.aggregate([
      { $match: { student_id: ObjId(studentId), school_id: ObjId(schoolId), status: { $nin: HIDDEN_FEE_STATUSES } } },
      { $group: {
        _id:            null,
        total_amount:   { $sum: { $add: ['$amount', '$carry_forward'] } },
        total_discount: { $sum: '$discount' },
        total_fine:     { $sum: '$fine' },
      }},
    ]),
  ]);

  const data = await Promise.all(assigns.map(async (a) => {
    const payments  = await FeeCollect.find({ fee_assign_id: a._id }).sort({ paid_date: -1 });
    const totalPaid = payments.reduce((s, p) => s + p.amount_paid, 0);
    const netAmount = a.amount - (a.discount || 0) + (a.fine || 0) + (a.carry_forward || 0);
    return { ...a.toObject(), payments, total_paid: totalPaid, net_amount: netAmount, balance: Math.max(0, netAmount - totalPaid) };
  }));

  const agg      = summaryAgg[0] || { total_amount: 0, total_discount: 0, total_fine: 0 };
  const paidAgg  = await FeeCollect.aggregate([
    { $match: { fee_assign_id: { $in: assigns.map(a => a._id) } } },
    { $group: { _id: null, total_paid: { $sum: '$amount_paid' } } },
  ]);
  const totalPaid = paidAgg[0]?.total_paid || 0;
  const netTotal  = agg.total_amount - (agg.total_discount || 0) + (agg.total_fine || 0);

  return {
    data, total, page, limit,
    summary: { total_amount: agg.total_amount, net_total: netTotal, total_paid: totalPaid, balance: Math.max(0, netTotal - totalPaid) },
  };
};

// ─── Student: get my payment history ─────────────────────────────────────────
const getStudentPayments = async (studentId, schoolId, query) => {
  const { page, limit, skip } = paginate(query);
  const assigns = await FeeAssign.find({ student_id: studentId, school_id: schoolId }).select('_id');
  const [data, total] = await Promise.all([
    FeeCollect.find({ fee_assign_id: { $in: assigns.map(a => a._id) } })
      .populate({ path: 'fee_assign_id', populate: { path: 'fee_master_id', populate: ['fee_group_id', 'fee_type_id'] } })
      .sort({ paid_date: -1 }).skip(skip).limit(limit),
    FeeCollect.countDocuments({ fee_assign_id: { $in: assigns.map(a => a._id) } }),
  ]);
  return { data, total, page, limit };
};

module.exports = {
  getGroups, createGroup, updateGroup, deleteGroup,
  getTypes,  createType,  updateType,  deleteType,
  getMasters,createMaster,updateMaster,deleteMaster,
  bulkAssign, getAssignments, editAssignment,
  collectFee, collectReceipt, getReceipt, searchFeeStudents, getStudentDues, markReceiptPrinted, getPayments,
  getFeeReport, updateOverdue,
  getCollectionReport, getTodaySummary,
  getStudentFees, getStudentPayments,
};