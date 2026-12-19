import { useEffect, useMemo, useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Search, ArrowLeft, Loader2 } from 'lucide-react'
import api from '@/api/axios'
import { feesAPI } from '@/api'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { Input, Label, Avatar } from '@/components/ui/index.jsx'
import { fCurrency, fDate } from '@/utils/format'
import { cn } from '@/utils/cn'
import { toast } from '@/hooks/useToast'
import { useDebouncedValue } from './FeeCollectionReports'

// "online" is not offered here: online payments come through Razorpay in the student portal
const METHODS = [
  { value: 'cash',          label: 'Cash',          refLabel: '' },
  { value: 'upi',           label: 'UPI',           refLabel: 'UPI transaction ID' },
  { value: 'cheque',        label: 'Cheque',        refLabel: 'Cheque no. and bank' },
  { value: 'bank_transfer', label: 'Bank transfer', refLabel: 'Bank reference no.' },
  { value: 'card',          label: 'Card',          refLabel: 'Card slip / approval no.' },
]

const monthOf = (d) => (d ? new Date(d).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) : '')
const money   = (n) => Math.round((Number(n) || 0) * 100) / 100
const fieldCls = 'h-9 w-full rounded-lg border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
const cellInput = 'h-8 rounded-lg border bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring'
const MAX_LINES = 50

const studentMeta = (s) => [
  [s.class_name, s.section_name].filter(Boolean).join(' '),
  s.admission_no && `Adm ${s.admission_no}`,
  s.roll_number && `Roll ${s.roll_number}`,
  s.phone,
].filter(Boolean).join(' · ')

const ErrorBlock = ({ error, onRetry }) => (
  <div className="space-y-3 rounded-xl border border-destructive/30 bg-destructive/5 p-6 text-center">
    <p className="text-sm text-destructive">
      {error?.response?.data?.message || error?.message || 'Something went wrong'}
      {error?.response?.status ? ` (error ${error.response.status})` : ''}
    </p>
    <Button type="button" variant="outline" size="sm" onClick={onRetry}>Try again</Button>
  </div>
)

const Spinner = () => <div className="flex justify-center py-8"><Loader2 className="h-5 w-5 animate-spin text-primary" /></div>

// props: open, student (optional, from a table row), preselect (fee assignment id to tick),
//        onClose, onSaved(receipt, autoPrint)
export const CollectReceiptModal = ({ open, student: initialStudent, preselect, onClose, onSaved }) => {
  const qc = useQueryClient()
  const [student, setStudent]       = useState(initialStudent || null)
  const [searchText, setSearchText] = useState('')
  const search = useDebouncedValue(searchText, 350)
  const [mode, setMode]             = useState('amount') // 'amount' = pay an amount | 'choose' = tick the fees
  const [amount, setAmount]         = useState('')
  const [sel, setSel]               = useState({})       // { [assignId]: { checked, amount, upTo } }
  const [method, setMethod]         = useState('cash')
  const [reference, setReference]   = useState('')
  const [note, setNote]             = useState('')
  const [autoPrint, setAutoPrint]   = useState(() => localStorage.getItem('fee_auto_print') !== 'off')

  useEffect(() => {
    if (open) {
      setStudent(initialStudent || null)
      setSearchText(''); setAmount(''); setSel({}); setMethod('cash'); setReference(''); setNote('')
      setMode(preselect ? 'choose' : 'amount')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialStudent])

  // ── find a student
  const { data: found, isFetching: searching, isError: searchFailed, error: searchError, refetch: refetchSearch } = useQuery({
    queryKey: ['fee-find-students', search],
    queryFn:  () => api.get('/fees/find-students', { params: { search } }).then((r) => r.data.data),
    enabled:  open && !student && search.trim().length >= 2,
  })

  // ── everything the student owes, in the order a payment is applied (oldest due first)
  const { data: dues, isLoading: loadingDues, isError: duesFailed, error: duesError, refetch: refetchDues } = useQuery({
    queryKey: ['fee-student-dues', student?._id],
    queryFn:  () => api.get(`/fees/dues/${student._id}`).then((r) => r.data.data),
    enabled:  open && !!student,
    staleTime: 0,
  })
  const openFees     = dues?.fees || []
  const totalPending = dues?.total_pending || 0

  // ── "pay an amount": walk the fees in the same order the server will
  const paise      = Math.round((Number.isFinite(Number(amount)) ? Number(amount) : 0) * 100)
  const totalPaise = Math.round(totalPending * 100)
  const tooMuch    = paise > totalPaise
  const amountOk   = paise > 0 && !tooMuch && openFees.length > 0
  const preview = useMemo(() => {
    let left = amountOk ? paise : 0
    return openFees.map((f) => {
      const bp  = Math.round(f.balance * 100)
      const pay = Math.min(left, bp)
      left -= pay
      return { f, pay: pay / 100, left: (bp - pay) / 100 }
    })
  }, [openFees, paise, amountOk])
  const touched   = preview.filter((r) => r.pay > 0).length
  const tooMany   = touched > MAX_LINES
  const receiving = amountOk ? money(paise / 100) : 0
  const remaining = money(totalPending - receiving)

  // ── "choose fees": the old tick-the-fees table
  const { data: fees, isLoading: loadingFees, isError: feesFailed, error: feesError, refetch: refetchFees } = useQuery({
    queryKey: ['fee-student-pending', student?._id],
    queryFn:  () => feesAPI.getAssigns({ student_id: student._id, limit: 100 }).then((r) => r.data.data),
    enabled:  open && !!student && mode === 'choose',
    staleTime: 0,
  })
  const due = useMemo(() => (fees || []).filter((f) => f.status !== 'paid' && f.balance > 0), [fees])

  const defaults = (f) => ({ checked: true, amount: String(money(f.balance)), upTo: monthOf(f.due_date) })

  // tick the fee the clerk clicked "Collect" on
  useEffect(() => {
    if (!student || !fees || !preselect) return
    const f = due.find((x) => x._id === preselect)
    if (f) setSel({ [f._id]: defaults(f) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fees, student?._id, preselect])

  const toggle = (f) => setSel((s) => (
    s[f._id]?.checked
      ? { ...s, [f._id]: { ...s[f._id], checked: false } }
      : { ...s, [f._id]: { ...defaults(f), upTo: s[f._id]?.upTo ?? monthOf(f.due_date) } }
  ))
  const allChecked = due.length > 0 && due.every((f) => sel[f._id]?.checked)
  const toggleAll  = () => setSel(allChecked ? {} : Object.fromEntries(due.map((f) => [f._id, defaults(f)])))
  const setField   = (id, key, value) => setSel((s) => ({ ...s, [id]: { ...s[id], [key]: value } }))

  const lines = due.filter((f) => sel[f._id]?.checked).map((f) => ({ f, amount: Number(sel[f._id].amount), upTo: sel[f._id].upTo }))
  const lineOk = (l) => l.amount > 0 && l.amount <= l.f.balance + 0.005
  const totalPayable = money(lines.reduce((s, l) => s + l.f.balance, 0))
  const paying       = money(lines.reduce((s, l) => s + (l.amount || 0), 0))
  const dueAfter     = money(totalPayable - paying)

  const canSave   = mode === 'amount' ? (amountOk && !tooMany) : (lines.length > 0 && lines.every(lineOk))
  const methodCfg = METHODS.find((m) => m.value === method)
  const showDetails = mode === 'amount' ? openFees.length > 0 : due.length > 0

  const save = useMutation({
    mutationFn: () => {
      const common = {
        student_id: student._id,
        payment_method: method,
        transaction_id: reference.trim() || undefined,
        note: note.trim() || undefined,
      }
      const body = mode === 'amount'
        ? { ...common, mode: 'auto', amount: money(paise / 100) }
        : { ...common, lines: lines.map((l) => ({ fee_assign_id: l.f._id, amount: l.amount, up_to_month: l.upTo || undefined })) }
      return api.post('/fees/receipts', body).then((r) => r.data.data)
    },
    onSuccess: (d) => {
      localStorage.setItem('fee_auto_print', autoPrint ? 'on' : 'off')
      toast.success(`Receipt ${d.receipt.receipt_no} saved`)
      ;['fee-assigns', 'fee-today', 'fee-collection-report', 'fee-collection-payments', 'fee-student-pending', 'fee-student-dues', 'fee-find-students']
        .forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      onSaved?.(d.receipt, autoPrint)
    },
    onError: (e) => toast.error(e.response?.data?.message || 'Could not save the receipt'),
  })
  const saving = !!(save.isPending || save.isLoading)

  return (
    <Modal open={open} onClose={onClose} title="Collect fees" size="xl">
      {!student ? (
        <div className="space-y-4">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input autoFocus className="pl-9" placeholder="Search name, admission no, roll no or phone…"
              value={searchText} onChange={(e) => setSearchText(e.target.value)} />
          </div>

          {search.trim().length < 2 ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Type at least 2 characters to find a student.</p>
          ) : searching ? (
            <Spinner />
          ) : searchFailed ? (
            <ErrorBlock error={searchError} onRetry={refetchSearch} />
          ) : !found?.length ? (
            <p className="py-8 text-center text-sm text-muted-foreground">No student found for “{search}”.</p>
          ) : (
            <div className="space-y-2">
              {found.map((s) => (
                <button key={s._id} type="button" onClick={() => setStudent(s)}
                  className="flex w-full items-center gap-3 rounded-xl border border-border p-3 text-left transition-colors hover:bg-muted/40">
                  <Avatar name={s.name} size="sm" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{s.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{studentMeta(s)}</p>
                  </div>
                  <div className="text-right">
                    {s.pending_balance > 0 ? (
                      <>
                        <p className="text-sm font-bold text-red-500">{fCurrency(s.pending_balance)}</p>
                        <p className="text-[10px] text-muted-foreground">total pending · {s.pending_count} fee{s.pending_count !== 1 ? 's' : ''}</p>
                      </>
                    ) : <span className="text-xs text-emerald-600">No dues</span>}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <form className="space-y-5" onSubmit={(e) => { e.preventDefault(); if (canSave && !saving) save.mutate() }}>
          <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-muted/30 p-3">
            <div className="flex items-center gap-3">
              <Avatar name={student.name} size="sm" />
              <div>
                <p className="text-sm font-semibold">{student.name}</p>
                <p className="text-xs text-muted-foreground">{studentMeta(student)}</p>
              </div>
            </div>
            <div className="flex items-center gap-3">
              {dues && (
                <div className="text-right">
                  <p className="text-sm font-bold text-red-500">{fCurrency(totalPending)}</p>
                  <p className="text-[10px] text-muted-foreground">total pending</p>
                </div>
              )}
              <Button type="button" variant="ghost" size="sm" onClick={() => { setStudent(null); setSel({}); setAmount('') }}>
                <ArrowLeft className="h-4 w-4" /> Change student
              </Button>
            </div>
          </div>

          <div className="flex w-fit gap-1 rounded-lg bg-muted p-1">
            {[{ id: 'amount', label: 'Pay an amount' }, { id: 'choose', label: 'Choose fees' }].map((m) => (
              <button key={m.id} type="button" onClick={() => setMode(m.id)}
                className={cn('rounded-md px-3 py-1.5 text-xs font-medium transition-all',
                  mode === m.id ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
                {m.label}
              </button>
            ))}
          </div>

          {mode === 'amount' ? (
            loadingDues ? <Spinner /> : duesFailed ? <ErrorBlock error={duesError} onRetry={refetchDues} /> : openFees.length === 0 ? (
              <p className="rounded-xl border border-border p-6 text-center text-sm text-muted-foreground">This student has no pending fees.</p>
            ) : (
              <>
                <div className="grid grid-cols-3 gap-3 text-center">
                  {[
                    { label: 'Total pending',   value: fCurrency(totalPending), cls: 'text-red-500' },
                    { label: 'Receiving now',   value: fCurrency(receiving),    cls: 'text-emerald-600' },
                    { label: 'Pending after',   value: fCurrency(remaining),    cls: remaining > 0 ? 'text-red-500' : '' },
                  ].map((s) => (
                    <div key={s.label} className="rounded-xl border border-border p-3">
                      <p className={cn('font-display text-xl font-bold', s.cls)}>{s.value}</p>
                      <p className="text-xs text-muted-foreground">{s.label}</p>
                    </div>
                  ))}
                </div>

                <div className="space-y-1.5">
                  <Label>Amount received (₹)</Label>
                  <div className="flex gap-2">
                    <input type="number" min="0" step="0.01" autoFocus value={amount} onChange={(e) => setAmount(e.target.value)}
                      placeholder={`up to ${totalPending}`}
                      className={cn('h-11 flex-1 rounded-lg border bg-background px-3 text-lg font-semibold focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring', tooMuch ? 'border-destructive' : 'border-input')} />
                    <Button type="button" variant="outline" onClick={() => setAmount(String(totalPending))}>Pay all {fCurrency(totalPending)}</Button>
                  </div>
                  {tooMuch && <p className="text-xs text-destructive">That is more than the total pending ({fCurrency(totalPending)}). Paying more than what is due is not allowed.</p>}
                  {tooMany && <p className="text-xs text-destructive">This payment would settle more than {MAX_LINES} fees. Collect part of it first, then the rest.</p>}
                </div>

                <div className="overflow-x-auto rounded-xl border border-border">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/40 text-xs text-muted-foreground">
                      <tr>
                        <th className="p-2 text-left font-medium">Fee (oldest first)</th>
                        <th className="p-2 text-left font-medium">Due</th>
                        <th className="p-2 text-right font-medium">Balance</th>
                        <th className="p-2 text-right font-medium">Paying now</th>
                        <th className="p-2 text-right font-medium">Left</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.map(({ f, pay, left }) => (
                        <tr key={f._id} className={cn('border-t border-border', pay > 0 && 'bg-primary/5')}>
                          <td className="p-2">
                            <p className="font-medium">{f.head}</p>
                            <p className="text-xs text-muted-foreground">{[f.group, f.label].filter(Boolean).join(' · ')}</p>
                            {(f.carry_forward > 0 || f.fine > 0) && (
                              <p className="text-[11px] text-amber-600">
                                {[f.carry_forward > 0 && `incl. ${fCurrency(f.carry_forward)} previous due`, f.fine > 0 && `incl. ${fCurrency(f.fine)} late fine`].filter(Boolean).join(' · ')}
                              </p>
                            )}
                          </td>
                          <td className="p-2 text-muted-foreground">{f.due_date ? fDate(f.due_date) : '—'}</td>
                          <td className="p-2 text-right font-semibold">{fCurrency(f.balance)}</td>
                          <td className={cn('p-2 text-right font-semibold', pay > 0 ? 'text-emerald-600' : 'text-muted-foreground')}>{pay > 0 ? fCurrency(pay) : '—'}</td>
                          <td className={cn('p-2 text-right', left > 0 ? 'text-red-500' : 'text-emerald-600')}>{left > 0 ? fCurrency(left) : 'Cleared'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="text-xs text-muted-foreground">The amount is applied to the oldest due fees first, and one receipt is printed.</p>
              </>
            )
          ) : (
            loadingFees ? <Spinner /> : feesFailed ? <ErrorBlock error={feesError} onRetry={refetchFees} /> : due.length === 0 ? (
              <p className="rounded-xl border border-border p-6 text-center text-sm text-muted-foreground">This student has no pending fees.</p>
            ) : (
              <>
                <div className="overflow-x-auto rounded-xl border border-border">
                  <table className="w-full text-sm">
                    <thead className="bg-muted/40 text-xs text-muted-foreground">
                      <tr>
                        <th className="w-10 p-2"><input type="checkbox" checked={allChecked} onChange={toggleAll} title="Select all" /></th>
                        <th className="p-2 text-left font-medium">Fee</th>
                        <th className="p-2 text-right font-medium">Balance</th>
                        <th className="p-2 text-right font-medium">Pay now (₹)</th>
                        <th className="p-2 text-left font-medium">Up to month</th>
                      </tr>
                    </thead>
                    <tbody>
                      {due.map((f) => {
                        const row = sel[f._id]
                        const on  = !!row?.checked
                        const bad = on && !(Number(row.amount) > 0 && Number(row.amount) <= f.balance + 0.005)
                        return (
                          <tr key={f._id} className={cn('border-t border-border', on && 'bg-primary/5')}>
                            <td className="p-2 text-center"><input type="checkbox" checked={on} onChange={() => toggle(f)} /></td>
                            <td className="p-2">
                              <p className="font-medium">{f.fee_master_id?.fee_type_id?.name}</p>
                              <p className="text-xs text-muted-foreground">
                                {[f.fee_master_id?.fee_group_id?.name, f.label, f.due_date && `Due ${fDate(f.due_date)}`].filter(Boolean).join(' · ')}
                              </p>
                              {(f.carry_forward > 0 || f.fine > 0) && (
                                <p className="text-[11px] text-amber-600">
                                  {[f.carry_forward > 0 && `incl. ${fCurrency(f.carry_forward)} previous due`, f.fine > 0 && `incl. ${fCurrency(f.fine)} late fine`].filter(Boolean).join(' · ')}
                                </p>
                              )}
                            </td>
                            <td className="p-2 text-right font-semibold text-red-500">{fCurrency(f.balance)}</td>
                            <td className="p-2 text-right">
                              <input type="number" min="0" step="0.01" disabled={!on} value={on ? row.amount : ''}
                                onChange={(e) => setField(f._id, 'amount', e.target.value)}
                                className={cn(cellInput, 'w-28 text-right', bad ? 'border-destructive' : 'border-input', !on && 'opacity-40')} />
                            </td>
                            <td className="p-2">
                              <input type="text" maxLength={40} disabled={!on} value={on ? (row.upTo || '') : ''}
                                onChange={(e) => setField(f._id, 'upTo', e.target.value)} placeholder="e.g. October 2026"
                                className={cn(cellInput, 'w-40 border-input', !on && 'opacity-40')} />
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="grid grid-cols-3 gap-3 text-center">
                  {[
                    { label: 'Selected fees',  value: fCurrency(totalPayable), cls: '' },
                    { label: 'Receiving now',  value: fCurrency(paying),       cls: 'text-emerald-600' },
                    { label: 'Due after this', value: fCurrency(dueAfter),     cls: dueAfter > 0 ? 'text-red-500' : '' },
                  ].map((s) => (
                    <div key={s.label} className="rounded-xl border border-border p-3">
                      <p className={cn('text-lg font-bold font-display', s.cls)}>{s.value}</p>
                      <p className="text-xs text-muted-foreground">{s.label}</p>
                    </div>
                  ))}
                </div>
              </>
            )
          )}

          {showDetails && (
            <>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label>Payment mode</Label>
                  <select value={method} onChange={(e) => setMethod(e.target.value)} className={fieldCls}>
                    {METHODS.map((m) => <option key={m.value} value={m.value}>{m.label}</option>)}
                  </select>
                </div>
                {method !== 'cash' ? (
                  <div className="space-y-1.5">
                    <Label>{methodCfg?.refLabel} <span className="font-normal text-muted-foreground">(printed on the receipt)</span></Label>
                    <Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Reference" />
                  </div>
                ) : <div />}
                <div className="space-y-1.5 sm:col-span-2">
                  <Label>Note <span className="font-normal text-muted-foreground">(optional, not printed)</span></Label>
                  <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Any note…" />
                </div>
              </div>

              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={autoPrint} onChange={(e) => setAutoPrint(e.target.checked)} />
                Open the print dialog automatically after saving
              </label>
            </>
          )}

          <div className="flex justify-end gap-2 border-t border-border pt-4">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={!canSave || saving} loading={saving}>
              {autoPrint ? 'Save & print receipt' : 'Save receipt'}
            </Button>
          </div>
        </form>
      )}
    </Modal>
  )
}
