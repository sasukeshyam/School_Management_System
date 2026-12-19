import { useEffect, useRef, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Printer, Loader2 } from 'lucide-react'
import api from '@/api/axios'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { amountInWords } from '@/utils/amountInWords'
import { toast } from '@/hooks/useToast'
import { printHtml } from '@/utils/printHtml'
import { groupPreviousDues } from '@/utils/receiptRows'

const MODE_LABEL = { cash: 'Cash', upi: 'UPI', cheque: 'Cheque', bank_transfer: 'Bank transfer', online: 'Online', card: 'Card' }
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-/i

// 1234.5 -> ['1,234', '50']   (the paper receipt has separate Rs. and P. columns)
const rupeesPaise = (n) => {
  const v = Math.round((Number(n) || 0) * 100)
  return [Math.floor(v / 100).toLocaleString('en-IN'), String(v % 100).padStart(2, '0')]
}

// Plain CSS (no Tailwind) so the same markup looks identical on screen and in the print iframe.
// Sized for a 10 cm x 15 cm receipt.
const CSS = `
.mr-page{box-sizing:border-box;width:100mm;min-height:150mm;padding:4mm;background:#fff;color:#000;font-family:Arial,Helvetica,sans-serif;font-size:8pt;line-height:1.25;position:relative}
.mr-page *{box-sizing:border-box}
.mr-top{display:flex;justify-content:space-between;align-items:center;margin-bottom:1.5mm}
.mr-tag{border:1px solid #000;padding:.4mm 1.8mm;font-weight:700;font-size:7.5pt}
.mr-mob{font-weight:700;font-size:8pt}
.mr-head{display:flex;align-items:center;gap:2.5mm}
.mr-logo{width:14mm;height:14mm;object-fit:contain;border:1px solid #000;flex:none}
.mr-hd{flex:1;min-width:0}
.mr-name{font-size:14pt;font-weight:900;text-transform:uppercase;line-height:1.05}
.mr-row{display:flex;justify-content:space-between;font-size:8pt;margin-top:.8mm}
.mr-addr{text-align:center;font-weight:700;font-size:8pt;margin-top:1.5mm}
.mr-regd{text-align:center;font-size:8pt}
.mr-tagline{text-align:center;font-size:7pt;font-style:italic}
.mr-field{display:flex;gap:1.5mm;align-items:baseline;border-bottom:1px dotted #000;margin-top:2.2mm;padding-bottom:.4mm}
.mr-field span{white-space:nowrap}
.mr-field b{font-size:9pt}
.mr-three{display:flex;gap:2mm;margin-top:2mm}
.mr-three .mr-field{flex:1;margin-top:0}
.mr-meta{font-size:7pt;margin-top:1mm}
table.mr-t{width:100%;border-collapse:collapse;margin-top:2.5mm}
.mr-t th,.mr-t td{border:1px solid #000;padding:.7mm 1.3mm;vertical-align:top}
.mr-t th{font-size:7.5pt;text-align:center}
.mr-c{text-align:center}
.mr-r{text-align:right;white-space:nowrap}
.mr-small{font-size:6.5pt}
.mr-sum td,.mr-sum th{font-size:8pt}
.mr-word{font-weight:700;font-size:7.5pt}
.mr-sign{display:flex;justify-content:space-between;gap:4mm;margin-top:9mm}
.mr-sign div{flex:1;text-align:center;font-size:7.5pt}
.mr-line{border-top:1px solid #000;margin-bottom:.6mm}
.mr-date{margin-top:2mm;font-size:7.5pt}
.mr-dues{margin-top:1.5mm;font-size:8pt;text-align:right}
.mr-dup{position:absolute;right:5mm;top:23mm;border:1.5px solid #000;padding:.5mm 2mm;font-weight:800;font-size:11pt;letter-spacing:1px;transform:rotate(-12deg);opacity:.75}
`

export const ReceiptSheet = ({ receipt, school, duplicate = false }) => {
  const st    = receipt.student || {}
  const lines = groupPreviousDues(receipt.lines || [], receipt.paid_date, school?.timezone)
  const mode  = MODE_LABEL[receipt.payment_method] || receipt.payment_method
  const ref   = receipt.transaction_id && !UUID_RE.test(receipt.transaction_id) ? receipt.transaction_id : ''
  const [totR, totP] = rupeesPaise(receipt.total_payable)
  const [paidR, paidP] = rupeesPaise(receipt.total_paid)
  const [dueR, dueP] = rupeesPaise(receipt.total_due)
  const [duesR, duesP] = rupeesPaise(receipt.dues_after)
  const receiver = receipt.payment_method === 'online' ? 'Online payment' : receipt.collected_by?.name
  const when = receipt.paid_date
    ? new Date(receipt.paid_date).toLocaleString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true })
    : ''

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="mr-page">
        {duplicate && <div className="mr-dup">DUPLICATE</div>}

        <div className="mr-top">
          <span className="mr-tag">MONEY RECEIPT</span>
          {school?.phone && <span className="mr-mob">Mob. : {school.phone}</span>}
        </div>

        <div className="mr-head">
          {school?.logo && <img className="mr-logo" src={school.logo} alt="" />}
          <div className="mr-hd">
            <div className="mr-name">{school?.name || 'School'}</div>
            <div className="mr-row">
              <span>{school?.established_year ? `Estd : ${school.established_year}` : ''}</span>
              <span>No. <b>{receipt.receipt_no}</b></span>
            </div>
          </div>
        </div>
        {school?.address && <div className="mr-addr">{school.address}</div>}
        {school?.registration_no && <div className="mr-regd">Regd. No. - {school.registration_no}</div>}
        {school?.tagline && <div className="mr-tagline">{school.tagline}</div>}

        <div className="mr-field"><span>Student Name</span><b>{st.name}</b></div>
        <div className="mr-three">
          <div className="mr-field"><span>Class</span><b>{st.class_name}</b></div>
          <div className="mr-field"><span>Section</span><b>{st.section_name}</b></div>
          <div className="mr-field"><span>Roll No.</span><b>{st.roll_number}</b></div>
        </div>
        {(st.admission_no || st.session_name) && (
          <div className="mr-meta">
            {st.admission_no ? `Adm. No. ${st.admission_no}` : ''}{st.admission_no && st.session_name ? '  ·  ' : ''}{st.session_name ? `Session ${st.session_name}` : ''}
          </div>
        )}

        <table className="mr-t">
          <thead>
            <tr>
              <th style={{ width: '8mm' }}>Sl.</th>
              <th>PARTICULARS / UP TO MONTH</th>
              <th style={{ width: '17mm' }}>Rs.</th>
              <th style={{ width: '8mm' }}>P.</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => {
              const [r, p] = rupeesPaise(l.payable)
              const sub = [l.up_to_month && `Up to ${l.up_to_month}`, l.note].filter(Boolean).join(' · ')
              return (
                <tr key={i}>
                  <td className="mr-c">{i + 1}.</td>
                  <td>{l.head}{sub && <div className="mr-small">{sub}</div>}</td>
                  <td className="mr-r">{r}</td>
                  <td className="mr-c">{p}</td>
                </tr>
              )
            })}
          </tbody>
        </table>

        <table className="mr-t mr-sum">
          <tbody>
            <tr>
              <td rowSpan={3}>
                <div className="mr-small">In Word</div>
                <div className="mr-word">{amountInWords(receipt.total_paid)}</div>
                <div className="mr-small" style={{ marginTop: '1mm' }}>Paid by {mode}{ref ? ` · Ref ${ref}` : ''}</div>
              </td>
              <th style={{ width: '12mm', textAlign: 'left' }}>Total</th>
              <td className="mr-r" style={{ width: '17mm' }}>{totR}</td>
              <td className="mr-c" style={{ width: '8mm' }}>{totP}</td>
            </tr>
            <tr>
              <th style={{ textAlign: 'left' }}>Paid</th>
              <td className="mr-r">{paidR}</td>
              <td className="mr-c">{paidP}</td>
            </tr>
            <tr>
              <th style={{ textAlign: 'left' }}>Due</th>
              <td className="mr-r">{dueR}</td>
              <td className="mr-c">{dueP}</td>
            </tr>
          </tbody>
        </table>

        {receipt.dues_after != null && (
          <div className="mr-dues">Total dues after this payment : <b>{duesR}.{duesP}</b></div>
        )}

        <div className="mr-sign">
          <div><div className="mr-line" />Guardian Signature</div>
          <div><div className="mr-line" />Clerk / Receiver{receiver ? `: ${receiver}` : ''}</div>
        </div>
        <div className="mr-date">Date : {when}</div>
      </div>
    </>
  )
}

// receiptId = open; null/undefined = closed.  autoPrint opens the print dialog as soon as it loads.
export const ReceiptModal = ({ receiptId, autoPrint = false, onClose }) => {
  const qc   = useQueryClient()
  const open = !!receiptId
  const { data: receipt, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['fee-receipt', receiptId],
    queryFn:  () => api.get(`/fees/receipts/${receiptId}`).then((r) => r.data.data),
    enabled:  open,
    staleTime: 0,
    refetchOnWindowFocus: false, // a receipt doesn't change while you look at it
  })
  const { data: school, isError: schoolError, error: schoolFailure, refetch: refetchSchool } = useQuery({
    queryKey: ['school-profile'],
    queryFn:  () => api.get('/schools/me').then((r) => r.data.data),
    enabled:  open,
  })
  const [busy, setBusy] = useState(false)
  const autoDone = useRef(false)

  const printCount = receipt?.print_count || 0
  const duplicate  = printCount > 0

  const doPrint = async () => {
    if (!receipt) return
    setBusy(true)
    try {
      const markup = renderToStaticMarkup(<ReceiptSheet receipt={receipt} school={school} duplicate={duplicate} />)
      await printHtml(markup, '100mm 150mm')
      api.post(`/fees/receipts/${receipt._id}/printed`)
        .then(() => qc.invalidateQueries({ queryKey: ['fee-receipt', receipt._id] }))
        .catch(() => {})
    } catch {
      toast.error('Could not open the print dialog')
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => { autoDone.current = false }, [receiptId])
  useEffect(() => {
    if (autoPrint && receipt && school && !autoDone.current) {
      autoDone.current = true
      doPrint()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoPrint, receipt, school])

  return (
    <Modal open={open} onClose={onClose} title={receipt ? `Receipt ${receipt.receipt_no}` : 'Receipt'} size="md">
      {(!receipt && isError) || (!school && schoolError) ? (
        <div className="space-y-3 py-10 text-center">
          <p className="text-sm text-muted-foreground">
            {(!receipt ? error : schoolFailure)?.response?.data?.message || (!receipt ? error : schoolFailure)?.message || 'This receipt could not be opened.'}
            {(!receipt ? error : schoolFailure)?.response?.status ? ` (error ${(!receipt ? error : schoolFailure).response.status})` : ''}
          </p>
          <Button variant="outline" size="sm" onClick={() => { refetch(); refetchSchool() }}>Try again</Button>
        </div>
      ) : isLoading || !receipt || !school ? (
        <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
      ) : (
        <div className="space-y-4">
          <div className="flex justify-center overflow-auto rounded-xl bg-muted/40 p-4">
            <div className="bg-white text-black shadow-md">
              <ReceiptSheet receipt={receipt} school={school} duplicate={duplicate} />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-xs text-xs text-muted-foreground">
              {printCount > 0
                ? `Printed ${printCount} time${printCount !== 1 ? 's' : ''}. Every further print is marked DUPLICATE.`
                : 'Not printed yet. The first print is the original.'}
            </p>
            <Button onClick={doPrint} loading={busy}><Printer className="h-4 w-4" /> Print receipt</Button>
          </div>
          <p className="text-[11px] text-muted-foreground">
            Prints on 10 cm × 15 cm paper. In the print dialog choose that paper size, margins "None", and turn off "Headers and footers".
          </p>
        </div>
      )}
    </Modal>
  )
}
