const TZ = 'Asia/Kolkata'

// 'YYYY-MM' of an instant as seen in the school's timezone
const ymKey = (date, tz) => {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: tz || TZ, year: 'numeric', month: '2-digit' }).formatToParts(new Date(date))
  const get = (t) => parts.find((p) => p.type === t)?.value
  return `${get('year')}-${get('month')}`
}
const monthLabel = (date, tz) =>
  new Date(date).toLocaleDateString('en-IN', { month: 'long', year: 'numeric', timeZone: tz || TZ })

// Fees that were due BEFORE the month of payment print as ONE "Previous Due" line (like the paper
// receipt); this month's fees stay as separate lines. Lines without a due date are left alone.
export const groupPreviousDues = (lines, paidDate, tz) => {
  if (!paidDate || !lines?.length) return lines || []
  const nowKey = ymKey(paidDate, tz)
  const prev = [], cur = []
  for (const l of lines) (l.due_date && ymKey(l.due_date, tz) < nowKey ? prev : cur).push(l)
  if (!prev.length) return lines
  const last = prev.reduce((a, b) => (new Date(b.due_date) > new Date(a.due_date) ? b : a))
  const sum = (k) => Math.round(prev.reduce((s, l) => s + (Number(l[k]) || 0), 0) * 100) / 100
  return [
    { head: 'Previous Due', up_to_month: monthLabel(last.due_date, tz), note: '', payable: sum('payable'), paid: sum('paid') },
    ...cur,
  ]
}
