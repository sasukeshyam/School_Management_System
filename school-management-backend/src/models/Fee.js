const mongoose = require('mongoose');
const auditPlugin = require('../utils/baseSchema');
const { FEE_STATUS, PAYMENT_METHOD, TRANSACTION_TYPE } = require('../constants/enums');

const S = mongoose.Schema.Types.ObjectId;

// ─── FeeGroup ─────────────────────────────────────────────────────────────────
const feeGroupSchema = new mongoose.Schema({
  school_id:   { type: S, ref: 'School', required: true, index: true },
  name:        { type: String, required: true, trim: true },
  description: { type: String, trim: true },
  is_active:   { type: Boolean, default: true },
});
feeGroupSchema.plugin(auditPlugin);
const FeeGroup = mongoose.model('FeeGroup', feeGroupSchema);

// ─── FeeType ──────────────────────────────────────────────────────────────────
const feeTypeSchema = new mongoose.Schema({
  school_id:   { type: S, ref: 'School', required: true, index: true },
  name:        { type: String, required: true, trim: true },
  code:        { type: String, required: true, trim: true, uppercase: true },
  description: { type: String, trim: true },
  is_active:   { type: Boolean, default: true },
});
feeTypeSchema.index({ code: 1, school_id: 1 }, { unique: true });
feeTypeSchema.plugin(auditPlugin);
const FeeType = mongoose.model('FeeType', feeTypeSchema);

// ─── FeeMaster ────────────────────────────────────────────────────────────────
const feeMasterSchema = new mongoose.Schema({
  school_id:      { type: S, ref: 'School',    required: true, index: true },
  session_id:     { type: S, ref: 'Session',   required: true, index: true },
  fee_group_id:   { type: S, ref: 'FeeGroup',  required: true, index: true },
  fee_type_id:    { type: S, ref: 'FeeType',   required: true, index: true },
  class_setup_id: { type: S, ref: 'ClassSetup', index: true },
  amount:         { type: Number, required: true, min: 0 },
  due_date:       { type: Date },
  is_active:      { type: Boolean, default: true },
});
feeMasterSchema.plugin(auditPlugin);
const FeeMaster = mongoose.model('FeeMaster', feeMasterSchema);

// ─── FeeAssign ────────────────────────────────────────────────────────────────
const feeAssignSchema = new mongoose.Schema({
  school_id:           { type: S, ref: 'School',    required: true, index: true },
  fee_master_id:       { type: S, ref: 'FeeMaster', required: true, index: true },
  student_id:          { type: S, ref: 'Student',   required: true, index: true },
  amount:              { type: Number, required: true, min: 0 },
  discount:            { type: Number, default: 0 },
  fine:                { type: Number, default: 0 },
  due_date:            { type: Date },
  status:              { type: String, enum: FEE_STATUS, default: 'unpaid', index: true },
  // ─── Carry Forward ────────────────────────────────────────────────────────
  carry_forward:       { type: Number, default: 0 }, // balance carried from previous period
  previous_assign_id:  { type: S, ref: 'FeeAssign', default: null }, // which assign this carry came from
  label:               { type: String, trim: true }, // e.g. "July Installment", "Q1 Fee"
  invoice_no:          { type: String, trim: true },
  last_payment_at:     { type: Date },
});

feeAssignSchema.index({ fee_master_id: 1, student_id: 1, label: 1 });
feeAssignSchema.index({ school_id: 1, status: 1, due_date: 1 });

// Virtual: net payable = amount - discount + fine + carry_forward
feeAssignSchema.virtual('net_amount').get(function () {
  return this.amount - (this.discount || 0) + (this.fine || 0) + (this.carry_forward || 0);
});

feeAssignSchema.plugin(auditPlugin);
const FeeAssign = mongoose.model('FeeAssign', feeAssignSchema);

// ─── FeeCollect ───────────────────────────────────────────────────────────────
const feeCollectSchema = new mongoose.Schema({
  school_id:      { type: S, ref: 'School',    required: true, index: true },
  fee_assign_id:  { type: S, ref: 'FeeAssign', required: true, index: true },
  amount_paid:    { type: Number, required: true, min: 0 },
  paid_date:      { type: Date, default: Date.now },
  payment_method: { type: String, enum: PAYMENT_METHOD, default: 'cash' },
  transaction_id: { type: String, trim: true },
  receipt_no:     { type: String, trim: true },
  note:           { type: String, trim: true },
  collected_by:   { type: S, ref: 'User' },
  gateway:        { type: String, enum: ['manual','razorpay','stripe'], default: 'manual' },
  gateway_order_id: { type: String, trim: true },
  // full = cleared in one payment, partial = balance left, final = cleared the rest after earlier instalments
  payment_type:   { type: String, enum: ['full', 'partial', 'final'] },
  receipt_id:     { type: S, ref: 'FeeReceipt', index: true }, // the receipt this payment belongs to
});
feeCollectSchema.index({ school_id: 1, paid_date: -1 });
feeCollectSchema.plugin(auditPlugin);

// After saving a payment, update FeeAssign status
feeCollectSchema.post('save', async function () {
  try {
    const FeeAssign  = mongoose.model('FeeAssign');
    const FeeCollect = mongoose.model('FeeCollect');
    const assign = await FeeAssign.findById(this.fee_assign_id);
    if (!assign) return;

    const totalPaidAgg = await FeeCollect.aggregate([
      { $match: { fee_assign_id: this.fee_assign_id } },
      { $group: { _id: null, total: { $sum: '$amount_paid' } } },
    ]);
    const paid      = totalPaidAgg[0]?.total || 0;
    const netAmount = assign.amount - (assign.discount || 0) + (assign.fine || 0) + (assign.carry_forward || 0);

    if (paid >= netAmount)      assign.status = 'paid';
    else if (paid > 0)          assign.status = 'partial';
    else                        assign.status = 'unpaid';

    await assign.save();
  } catch (err) {
    console.error('FeeCollect post-save error:', err.message);
  }
});

const FeeCollect = mongoose.model('FeeCollect', feeCollectSchema);

// ─── Transaction ──────────────────────────────────────────────────────────────
const transactionSchema = new mongoose.Schema({
  school_id:   { type: S, ref: 'School', required: true, index: true },
  type:        { type: String, enum: TRANSACTION_TYPE, required: true },
  description: { type: String, trim: true },
  amount:      { type: Number, required: true },
  date:        { type: Date, default: Date.now },
  reference:   { type: String, trim: true },
  category:    { type: String, trim: true },
});
transactionSchema.plugin(auditPlugin);
const Transaction = mongoose.model('Transaction', transactionSchema);

// ─── FeeCounter — gap-free receipt numbers: one sequence per school per financial year ──
const feeCounterSchema = new mongoose.Schema({
  _id: { type: String },
  seq: { type: Number, default: 0 },
}, { versionKey: false });
const FeeCounter = mongoose.model('FeeCounter', feeCounterSchema);

// ─── FeeReceipt — one receipt can settle several fee lines for one student ────
const feeReceiptSchema = new mongoose.Schema({
  school_id:  { type: S, ref: 'School',  required: true, index: true },
  receipt_no: { type: String, required: true },
  fy_label:   { type: String, required: true },
  seq:        { type: Number, required: true },
  student_id: { type: S, ref: 'Student', required: true, index: true },
  // shown on the printed receipt, frozen at the time of payment
  student: {
    name:         { type: String, trim: true },
    admission_no: { type: String, trim: true },
    roll_number:  { type: String, trim: true },
    class_name:   { type: String, trim: true },
    section_name: { type: String, trim: true },
    session_name: { type: String, trim: true },
  },
  lines: [{
    _id:           false,
    fee_assign_id: { type: S, ref: 'FeeAssign', required: true },
    fee_collect_id:{ type: S, ref: 'FeeCollect' },
    head:          { type: String, required: true, trim: true },
    up_to_month:   { type: String, trim: true },
    due_date:      { type: Date },   // lets the printed receipt group older dues into "Previous Due"
    note:          { type: String, trim: true },
    payable:       { type: Number, required: true, min: 0 }, // balance on this head before the payment
    paid:          { type: Number, required: true, min: 0 }, // received now
  }],
  total_payable:  { type: Number, required: true, min: 0 },  // sum of line.payable
  total_paid:     { type: Number, required: true, min: 0 },  // sum of line.paid
  total_due:      { type: Number, required: true, min: 0 },  // total_payable - total_paid
  dues_before:    { type: Number, min: 0 },                  // everything the student owed before this payment
  dues_after:     { type: Number, min: 0 },                  // everything the student still owes after it
  payment_method: { type: String, enum: PAYMENT_METHOD, default: 'cash' },
  transaction_id: { type: String, trim: true },
  note:           { type: String, trim: true },
  paid_date:      { type: Date, default: Date.now },
  collected_by:   { type: S, ref: 'User' },
  print_count:    { type: Number, default: 0 },
  last_printed_at:{ type: Date },
});
feeReceiptSchema.index({ school_id: 1, receipt_no: 1 }, { unique: true });
feeReceiptSchema.index({ school_id: 1, paid_date: -1 });
feeReceiptSchema.plugin(auditPlugin);
const FeeReceipt = mongoose.model('FeeReceipt', feeReceiptSchema);

module.exports = { FeeGroup, FeeType, FeeMaster, FeeAssign, FeeCollect, FeeReceipt, FeeCounter, Transaction };
