const ONES = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve', 'Thirteen', 'Fourteen', 'Fifteen', 'Sixteen', 'Seventeen', 'Eighteen', 'Nineteen']
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety']

const below100  = (n) => (n < 20 ? ONES[n] : TENS[Math.floor(n / 10)] + (n % 10 ? ` ${ONES[n % 10]}` : ''))
const below1000 = (n) => [n >= 100 ? `${ONES[Math.floor(n / 100)]} Hundred` : '', n % 100 ? below100(n % 100) : ''].filter(Boolean).join(' ')

// Indian numbering (thousand, lakh, crore).
// 12345.5 -> 'Rupees Twelve Thousand Three Hundred Forty Five and Fifty Paise Only'
export const amountInWords = (amount) => {
  const total = Math.round(Number(amount) * 100)
  if (!Number.isFinite(total) || total < 0) return ''
  const rupees = Math.floor(total / 100)
  const paise  = total % 100
  if (rupees >= 1e9) return '' // far beyond any fee receipt

  if (rupees === 0) return paise ? `${below100(paise)} Paise Only` : 'Rupees Zero Only'

  const parts = []
  const crore    = Math.floor(rupees / 1e7)
  const lakh     = Math.floor(rupees / 1e5) % 100
  const thousand = Math.floor(rupees / 1e3) % 100
  const rest     = rupees % 1000
  if (crore)    parts.push(`${below100(crore)} Crore`)
  if (lakh)     parts.push(`${below100(lakh)} Lakh`)
  if (thousand) parts.push(`${below100(thousand)} Thousand`)
  if (rest)     parts.push(below1000(rest))
  return `Rupees ${parts.join(' ')}${paise ? ` and ${below100(paise)} Paise` : ''} Only`
}
