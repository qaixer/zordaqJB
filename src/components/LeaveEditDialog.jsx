import { useState } from 'react'
import { Paperclip, X } from 'lucide-react'
import { formatDate } from '../lib/date'
import { checkLeaveFits, dateDays, leaveDays } from '../lib/leave'

const inputClass = 'min-h-11 w-full rounded-2xl border border-white/10 bg-ink/60 px-3.5 text-sm text-white outline-none transition placeholder:text-slate-500 focus:border-electric/70 focus:ring-2 focus:ring-electric/20'
const TYPES = [['MC', 'MC · Medical leave'], ['AL', 'AL · Annual leave'], ['UPL', 'UPL · Unpaid leave']]
const MAX_FILE_MB = 10

function Field({ label, hint, children }) {
  return <label className="grid gap-2 text-sm font-medium text-slate-200"><span>{label}</span>{children}{hint && <span className="text-xs font-normal text-slate-500">{hint}</span>}</label>
}

/**
 * Admin edit of one Approved leave: type, dates, admin remark, certificate and a required reason.
 * `leaves`/`balances` are used to show the balance check without this leave counted.
 */
export default function LeaveEditDialog({ leave, person, leaves, balances, onClose, onSave }) {
  const [form, setForm] = useState({ type: leave.type, start_date: leave.start_date, end_date: leave.end_date, remark: leave.remark || '', reason: '', file: null })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const set = (key) => (event) => setForm((prev) => ({ ...prev, [key]: event.target.value }))
  const others = leaves.filter((item) => item.id !== leave.id)
  const validDates = form.start_date && form.end_date && form.end_date >= form.start_date
  const leaveChanged = form.type !== leave.type || form.start_date !== leave.start_date || form.end_date !== leave.end_date
  // Balance only matters when type or dates change (remark/certificate-only edits are always allowed).
  const fitError = validDates && leaveChanged && form.type !== 'UPL' ? checkLeaveFits(others, balances, leave.staff_id, form.type, form.start_date, form.end_date) : ''
  const days = validDates ? leaveDays(form.start_date, form.end_date, form.type) : 0
  const skipped = validDates ? dateDays(form.start_date, form.end_date) - days : 0
  const changed = leaveChanged || form.remark.trim() !== (leave.remark || '').trim() || Boolean(form.file)

  async function submit(event) {
    event.preventDefault()
    setError('')
    if (!validDates) return setError('End date must be on or after the start date.')
    if (!changed) return setError('Nothing was changed.')
    if (!form.reason.trim()) return setError('Enter the reason for this change.')
    if (fitError) return setError(fitError)
    if (form.file && form.file.size > MAX_FILE_MB * 1024 * 1024) return setError(`The file is larger than ${MAX_FILE_MB} MB.`)
    setBusy(true)
    const result = await onSave(leave, form)
    setBusy(false)
    if (result?.error) setError(result.error)
    else onClose()
  }

  return <div className="fixed inset-0 z-[60] grid place-items-center overflow-y-auto bg-black/70 p-4">
    <section role="dialog" aria-modal="true" aria-label="Edit leave" className="my-6 w-full max-w-lg rounded-[1.5rem] border border-white/10 bg-panel p-4 shadow-glow sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <span className="inline-flex items-center rounded-full bg-electric/15 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-electric">Edit approved leave</span>
          <h2 className="mt-3 text-xl font-black text-white">{person?.nickname || 'Staff'} · {leave.type}</h2>
          <p className="mt-1 text-sm text-slate-500">Now: {leave.start_date === leave.end_date ? formatDate(leave.start_date) : `${formatDate(leave.start_date)} – ${formatDate(leave.end_date)}`}{leave.reason ? ` · ${leave.reason}` : ''}</p>
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="rounded-xl p-2 text-slate-500 hover:bg-white/5"><X size={18} /></button>
      </div>
      <form onSubmit={submit} className="mt-5 grid gap-4">
        <Field label="Leave type"><select value={form.type} onChange={set('type')} className={inputClass}>{TYPES.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Start date"><input type="date" required value={form.start_date} onChange={set('start_date')} className={inputClass} /></Field>
          <Field label="End date"><input type="date" required min={form.start_date || undefined} value={form.end_date} onChange={set('end_date')} className={inputClass} /></Field>
        </div>
        {validDates && <div className="text-xs text-slate-400">{days} day{days === 1 ? '' : 's'} {form.type === 'UPL' ? '(calendar days, deducted from pay)' : `of ${form.type}`}{skipped > 0 && form.type !== 'UPL' ? ` · ${skipped} Sun/holiday not counted` : ''}</div>}
        {fitError && <div className="rounded-2xl bg-red-400/10 p-3 text-sm text-red-100">{fitError}</div>}
        <Field label="Admin remark" hint="Shown with the leave record."><input value={form.remark} onChange={set('remark')} maxLength={500} placeholder="Example: MC slip received" className={inputClass} /></Field>
        <Field label="Medical certificate / attachment" hint={leave.attachment_name ? 'A file is already attached. Choose a new file to replace it.' : `Optional. Image or PDF, max ${MAX_FILE_MB} MB.`}>
          <input type="file" accept="image/*,application/pdf" onChange={(event) => setForm((prev) => ({ ...prev, file: event.target.files?.[0] || null }))} className="text-sm text-slate-300 file:mr-3 file:rounded-xl file:border-0 file:bg-white/10 file:px-3 file:py-2 file:text-sm file:font-semibold file:text-white" />
        </Field>
        {form.file && <div className="flex items-center gap-2 text-xs text-electric"><Paperclip size={13} /> {form.file.name}</div>}
        <Field label="Reason for change (required)" hint="Saved in the audit log with your name and the time."><input required value={form.reason} onChange={set('reason')} maxLength={500} placeholder="Example: MC slip received for 11 Dec" className={inputClass} /></Field>
        <div className="rounded-2xl border border-ember/20 bg-ember/10 p-3 text-xs leading-relaxed text-ember">
          Payroll uses this leave. Changing to or from UPL changes the pay deduction in the next payroll run that is not finalised yet. A finalised payslip does not change; make an adjustment in payroll instead. Past working days removed from this leave with no clock-in are marked ABSENT (unpaid), same as the daily auto-ABSENT check.
        </div>
        {error && <div className="rounded-2xl bg-red-400/10 p-3 text-sm text-red-100">{error}</div>}
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className="inline-flex min-h-11 flex-1 items-center justify-center rounded-2xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-white hover:bg-white/10">Cancel</button>
          <button type="submit" disabled={busy || !changed} className="inline-flex min-h-11 flex-1 items-center justify-center rounded-2xl bg-electric px-4 text-sm font-semibold text-ink hover:bg-white disabled:cursor-not-allowed disabled:opacity-50">{busy ? 'Saving…' : 'Save changes'}</button>
        </div>
      </form>
    </section>
  </div>
}
