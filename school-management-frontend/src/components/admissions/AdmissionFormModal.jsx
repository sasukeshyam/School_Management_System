import { useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { useQuery } from '@tanstack/react-query'
import { Printer, Loader2 } from 'lucide-react'
import api from '@/api/axios'
import { Modal } from '@/components/ui/Modal'
import { Button } from '@/components/ui/Button'
import { printHtml } from '@/utils/printHtml'
import { toast } from '@/hooks/useToast'

// Plain CSS so the preview and the print iframe look identical. Sized for A5 (148 x 210 mm).
const CSS = `
.af-page{box-sizing:border-box;width:148mm;min-height:210mm;padding:7mm;background:#fff;color:#000;font-family:Arial,Helvetica,sans-serif;font-size:8pt;line-height:1.3}
.af-page *{box-sizing:border-box}
.af-top{display:flex;justify-content:space-between;align-items:center}
.af-tag{border:1px solid #000;padding:.5mm 2.5mm;font-weight:700;font-size:9pt;letter-spacing:.4px}
.af-mob{font-weight:700;font-size:8.5pt}
.af-head{display:flex;align-items:center;gap:3mm;margin-top:2mm}
.af-logo{width:16mm;height:16mm;object-fit:contain;border:1px solid #000;flex:none}
.af-hd{flex:1;min-width:0}
.af-name{font-size:16pt;font-weight:900;text-transform:uppercase;line-height:1.05}
.af-estd{font-size:8pt;margin-top:.8mm}
.af-addr{text-align:center;font-weight:700;margin-top:1.5mm}
.af-regd{text-align:center}
.af-tagline{text-align:center;font-size:7pt;font-style:italic}
.af-row{display:flex;gap:3mm}
.af-f{display:flex;gap:1.5mm;align-items:flex-end;flex:1;min-width:0;margin-top:1.8mm}
.af-f .l{white-space:nowrap;font-size:7.5pt}
.af-f .v{flex:1;min-width:0;border-bottom:1px dotted #000;min-height:4.2mm;padding:0 1mm;font-weight:700;font-size:8.5pt;line-height:4.2mm;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.af-f .v.wrap{white-space:normal;overflow:visible;line-height:1.25}
.af-sec{margin-top:3mm;border:1px solid #000}
.af-sec h4{margin:0;padding:.6mm 2mm;border-bottom:1px solid #000;font-size:7.5pt;letter-spacing:.5px;text-transform:uppercase;background:#eee;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.af-body{padding:.5mm 2.5mm 2mm}
.af-photo{width:28mm;height:34mm;border:1px solid #000;flex:none;margin-top:2mm;display:flex;align-items:center;justify-content:center;text-align:center;font-size:6.5pt;padding:2mm}
.af-decl{font-size:7.5pt;margin:0;padding:1.5mm 2.5mm 0}
.af-sign{display:flex;justify-content:space-between;gap:6mm;padding:9mm 2.5mm 2mm}
.af-sign div{flex:1;text-align:center;font-size:7.5pt}
.af-line{border-top:1px solid #000;margin-bottom:.6mm}
`

const F = ({ label, value, flex, wrap }) => (
  <div className="af-f" style={flex ? { flex } : undefined}>
    <span className="l">{label}</span>
    <div className={`v${wrap ? ' wrap' : ''}`}>{value}</div>
  </div>
)

const cap = (s) => (s ? String(s).charAt(0).toUpperCase() + String(s).slice(1) : '')

// application = a submitted admission application (filled form); null = blank form to hand out
export const AdmissionFormSheet = ({ application, school }) => {
  const filled = !!application
  const a = application || {}
  // dates are stored at UTC midnight, so show them in UTC to keep the exact day
  const dob     = a.dob ? new Date(a.dob).toLocaleDateString('en-GB', { timeZone: 'UTC' }) : ''
  const applied = a.applied_at ? new Date(a.applied_at).toLocaleDateString('en-GB') : ''
  const ref     = filled && a._id ? String(a._id).slice(-8).toUpperCase() : ''

  return (
    <>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="af-page">
        <div className="af-top">
          <span className="af-tag">ADMISSION FORM</span>
          {school?.phone && <span className="af-mob">Mob. : {school.phone}</span>}
        </div>

        <div className="af-head">
          {school?.logo && <img className="af-logo" src={school.logo} alt="" />}
          <div className="af-hd">
            <div className="af-name">{school?.name || 'School'}</div>
            {school?.established_year && <div className="af-estd">Estd : {school.established_year}</div>}
          </div>
        </div>
        {school?.address && <div className="af-addr">{school.address}</div>}
        {school?.registration_no && <div className="af-regd">Regd. No. - {school.registration_no}</div>}
        {school?.tagline && <div className="af-tagline">{school.tagline}</div>}

        <div className="af-row">
          <F label="Form No. / Ref" value={ref} />
          <F label="Admission for session" value="" />
          <F label="Date" value={applied} />
        </div>

        <div className="af-sec">
          <h4>Student details</h4>
          <div className="af-body">
            <div className="af-row">
              <div style={{ flex: 1, minWidth: 0 }}>
                <F label="Name of student (in full)" value={a.student_name} />
                <div className="af-row">
                  <F label="Date of birth" value={dob} flex={1.2} />
                  <F label="Gender" value={filled ? cap(a.gender) : '☐ Male   ☐ Female   ☐ Other'} flex={1.4} />
                </div>
                <div className="af-row">
                  <F label="Blood group" value={a.blood_group} />
                  <F label="Religion" value={a.religion} />
                </div>
                <F label="Class applying for" value={a.class_applying_for} />
                <F label="Address" value={a.address} wrap />
              </div>
              <div className="af-photo">Affix recent passport size photograph</div>
            </div>
            {!filled && <F label="" value="" />}
            <div className="af-row">
              <F label="Previous school" value={a.previous_school} flex={2} />
              <F label="Class" value={a.previous_class} />
            </div>
          </div>
        </div>

        <div className="af-sec">
          <h4>Parent / guardian details</h4>
          <div className="af-body">
            <div className="af-row">
              <F label="Father's name" value={a.father_name} flex={2} />
              <F label="Phone" value={a.father_phone} />
            </div>
            <div className="af-row">
              <F label="Mother's name" value={a.mother_name} flex={2} />
              <F label="Phone" value={a.mother_phone} />
            </div>
            <div className="af-row">
              <F label="Guardian (if other)" value={a.guardian_name} flex={2} />
              <F label="Relation" value={a.relation} />
              <F label="Phone" value={a.guardian_phone} />
            </div>
            <F label="Email" value={a.guardian_email} />
          </div>
        </div>

        <div className="af-sec">
          <h4>Declaration</h4>
          <p className="af-decl">
            I hereby declare that the information given in this form is true and correct to the best of my knowledge,
            and I agree to abide by the rules and regulations of the school.
          </p>
          <div className="af-sign">
            <div><div className="af-line" />Date</div>
            <div><div className="af-line" />Signature of parent / guardian</div>
          </div>
        </div>

        <div className="af-sec">
          <h4>For office use only</h4>
          <div className="af-body">
            <div className="af-row">
              <F label="Admission No." value={a.admission_number} />
              <F label="Class / section allotted" value="" flex={1.3} />
            </div>
            <div className="af-row">
              <F label="Fee receipt No." value="" />
              <F label="Remarks" value="" flex={1.6} />
            </div>
            <div className="af-sign" style={{ padding: '8mm 0 0' }}>
              <div />
              <div><div className="af-line" />Principal / authorised signatory</div>
            </div>
          </div>
        </div>
      </div>
    </>
  )
}

// open = show; application null = blank form
export const AdmissionFormModal = ({ open, application, onClose }) => {
  const { data: school } = useQuery({
    queryKey: ['school-profile'],
    queryFn:  () => api.get('/schools/me').then((r) => r.data.data),
    enabled:  open,
  })
  const [busy, setBusy] = useState(false)

  const print = async () => {
    setBusy(true)
    try {
      const markup = renderToStaticMarkup(<AdmissionFormSheet application={application} school={school} />)
      await printHtml(markup, '148mm 210mm')
    } catch {
      toast.error('Could not open the print dialog')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal open={open} onClose={onClose} size="lg"
      title={application ? `Admission form — ${application.student_name}` : 'Blank admission form'}>
      {!school ? (
        <div className="flex justify-center py-12"><Loader2 className="h-6 w-6 animate-spin text-primary" /></div>
      ) : (
        <div className="space-y-4">
          <div className="overflow-auto rounded-xl bg-muted/40 p-4">
            <div className="mx-auto w-fit bg-white text-black shadow-md">
              <AdmissionFormSheet application={application} school={school} />
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-sm text-xs text-muted-foreground">
              Prints on A5 paper (14.8 × 21 cm). In the print dialog choose that paper size, margins "None", and turn off "Headers and footers".
            </p>
            <Button onClick={print} loading={busy}><Printer className="h-4 w-4" /> Print form</Button>
          </div>
        </div>
      )}
    </Modal>
  )
}
