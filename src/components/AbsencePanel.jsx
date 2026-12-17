import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, UserX } from 'lucide-react'
import { isSupabaseConfigured, supabase } from '../lib/supabase'
import { formatDate, todayLocal } from '../lib/date'
import { checkLeaveFits } from '../lib/leave'
import { DEFAULT_WORK_END, RESOLUTION_LABELS, awolStreaks, listIsOpen, noRecordList, parseWorkEnd, shiftDate } from '../lib/absence'

// Page Attendance (admin): senarai "Tiada rekod hari ini", rekod ABSENT aktif dan amaran AWOL.
// ABSENT disimpan dalam attendance_absences (bukan leave_requests). Semua perubahan melalui RPC
// (mark_attendance_absent, resolve_attendance_absence) yang tulis audit + hantar notifikasi staff.
// Nota: payroll belum potong ABSENT sehingga PR payroll yang baca table ini merge.

const LEAVE_REASON = 'Ditetapkan oleh admin: tiada rekod hadir'
const HISTORY_DAYS = 120
const btn = 'inline-flex min-h-9 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold transition disabled:cursor-not-allowed disabled:opacity-50'
const btnStyles = {
  MC: 'border border-white/10 bg-white/5 text-white hover:bg-white/10',
  AL: 'border border-white/10 bg-white/5 text-white hover:bg-white/10',
  UPL: 'border border-ember/30 bg-ember/10 text-ember hover:bg-ember/20',
  present: 'border border-lime/30 bg-lime/10 text-lime hover:bg-lime/20',
  ABSENT: 'border border-red-400/30 bg-red-500/10 text-red-200 hover:bg-red-500/20',
}

function malaysiaTimeNow() {
  return new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kuala_Lumpur', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date())
}

function rpcError(error) {
  return error?.message || 'Request failed.'
}

export default function AbsencePanel({ users, attendance, leaves, balances, employment, holidays, selectedDate, onAddLeave, onLeavesChanged }) {
  const [absences, setAbsences] = useState([])
  const [workEnd, setWorkEnd] = useState(DEFAULT_WORK_END)
  const [nowTime, setNowTime] = useState(malaysiaTimeNow)
  const [dialog, setDialog] = useState(null) // { kind: 'mark' | 'leave' | 'resolve', person, date, type, absence }
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [day, setDay] = useState(null) // { date, attendance, absences, leaves } untuk selectedDate
  const wantedDate = useRef(selectedDate)
  wantedDate.current = selectedDate
  const holidaySet = useMemo(() => new Set((holidays || []).map((row) => row.holiday_date)), [holidays])
  const nameOf = (id) => users.find((person) => person.id === id)?.nickname || 'Unknown staff'

  const loadAbsences = useCallback(async () => {
    if (!isSupabaseConfigured) return
    const from = shiftDate(todayLocal(), -HISTORY_DAYS)
    const { data, error: err } = await supabase.from('attendance_absences').select('*').gte('absence_date', from).order('absence_date', { ascending: false })
    if (err) { setLoadError(err.message); return }
    setLoadError('')
    setAbsences(data || [])
  }, [])

  // Waktu tamat kerja dari payroll_company (milik payroll, baca sahaja; admin RLS). Fallback 18:00.
  useEffect(() => {
    if (!isSupabaseConfigured) return
    supabase.from('payroll_company').select('work_end').limit(1).maybeSingle().then(({ data }) => setWorkEnd(parseWorkEnd(data?.work_end)))
  }, [])
  useEffect(() => { loadAbsences() }, [loadAbsences, leaves])

  // Data segar untuk tarikh dipilih: state `attendance` App dimuat sekali (tiada realtime, had 1,000 baris)
  // dan `absences` hanya 120 hari, jadi senarai "Tiada rekod" guna query khusus untuk hari itu.
  const loadDay = useCallback(async (date) => {
    if (!isSupabaseConfigured) return null
    const from = new Date(`${date}T00:00:00+08:00`).toISOString()
    const to = new Date(`${shiftDate(date, 1)}T00:00:00+08:00`).toISOString()
    const [att, abs, lv] = await Promise.all([
      supabase.from('attendance').select('staff_id, type, timestamp').eq('type', 'in').gte('timestamp', from).lt('timestamp', to),
      supabase.from('attendance_absences').select('staff_id, absence_date, status').eq('absence_date', date),
      supabase.from('leave_requests').select('id, staff_id, type, status, start_date, end_date').in('status', ['Pending', 'Approved']).lte('start_date', date).gte('end_date', date),
    ])
    const err = att.error || abs.error || lv.error
    if (err) { setLoadError(err.message); return null }
    const next = { date, attendance: att.data || [], absences: abs.data || [], leaves: lv.data || [] }
    if (date === wantedDate.current) setDay(next) // abaikan jawapan lewat untuk tarikh lain
    return next
  }, [])
  useEffect(() => {
    const timer = window.setInterval(() => setNowTime(malaysiaTimeNow()), 60000)
    return () => window.clearInterval(timer)
  }, [])

  const today = todayLocal()
  const open = listIsOpen(selectedDate, today, nowTime, workEnd)
  // `attendance` (App) hanya isyarat: admin tambah/ubah/padam clock dari editor → muat semula hari ini.
  useEffect(() => { if (open) loadDay(selectedDate) }, [open, selectedDate, leaves, absences, attendance, loadDay])
  const dayReady = day?.date === selectedDate
  const listFor = (data) => noRecordList({ users, date: selectedDate, attendance: data.attendance, leaves: data.leaves, absences: data.absences, employment, holidays: holidaySet })
  const list = open && dayReady ? listFor(day) : []
  const active = absences.filter((row) => row.status === 'absent')
  const streaks = awolStreaks(absences, holidaySet)

  function openDialog(next) {
    setDialog(next)
    setError('')
    setReason(next.kind === 'mark' ? 'Tiada clock-in dan tiada cuti' : '')
  }

  async function confirm() {
    if (!dialog) return
    const { kind, person, date, type, absence } = dialog
    const note = reason.trim()
    if (kind !== 'leave' && !note) { setError('Reason is required.'); return }
    if ((type === 'MC' || type === 'AL') && kind !== 'mark') {
      const fitError = checkLeaveFits(leaves, balances, person.id, type, date, date)
      if (fitError) { setError(fitError); return }
    }
    setBusy(true); setError('')
    let failure = ''
    if (kind !== 'resolve') {
      // Semak semula dengan data terkini: staff mungkin dah clock-in atau dah diputuskan sejak page dibuka.
      const fresh = await loadDay(date)
      if (!fresh || !listFor(fresh).some((row) => row.person.id === person.id && !row.pendingLeave)) {
        setBusy(false)
        setError('This staff member now has a clock-in, leave or decision for this day. Nothing was saved.')
        return
      }
    }
    if (kind === 'leave') {
      const result = await onAddLeave({ staff_id: person.id, type, start_date: date, end_date: date, reason: LEAVE_REASON, status: 'Approved', remark: note })
      failure = result?.error || ''
    } else if (kind === 'mark') {
      const { error: err } = await supabase.rpc('mark_attendance_absent', { p_staff_id: person.id, p_date: date, p_reason: note })
      if (err) failure = rpcError(err)
    } else {
      const { error: err } = await supabase.rpc('resolve_attendance_absence', { p_absence_id: absence.id, p_resolution: type, p_reason: note })
      if (err) failure = rpcError(err)
      else if (type !== 'present') await onLeavesChanged?.()
    }
    setBusy(false)
    if (failure) { setError(failure); return }
    setDialog(null)
    loadAbsences()
    loadDay(selectedDate)
  }

  if (!isSupabaseConfigured) return null

  const dialogTitle = !dialog ? '' : dialog.kind === 'mark' ? `Mark ${dialog.person.nickname} ABSENT` : dialog.kind === 'leave' ? `Record ${dialog.type} for ${dialog.person.nickname}` : `Change ABSENT to ${RESOLUTION_LABELS[dialog.type]}`

  return <>
    <section className="min-w-0 rounded-[1.5rem] border border-white/10 bg-panel/80 p-4 shadow-glow backdrop-blur sm:p-5">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div><h3 className="font-bold text-white">Tiada rekod hari ini</h3><p className="mt-1 text-xs text-slate-500">{formatDate(`${selectedDate}T00:00:00+08:00`)} · staff with no clock-in and no leave. Once the auto job is on, undecided staff become ABSENT at 20:00.</p></div>
        <UserX className="shrink-0 text-ember" size={20} />
      </div>
      {loadError && <div className="mb-3 rounded-2xl bg-red-400/10 p-3 text-sm text-red-100">{loadError}</div>}
      {!open && <div className="rounded-2xl bg-white/[.03] p-4 text-sm text-slate-400">{selectedDate > today ? 'Future date.' : `The list opens after work ends (${workEnd}).`}</div>}
      {open && !dayReady && <div className="rounded-2xl bg-white/[.03] p-4 text-sm text-slate-400">Loading…</div>}
      {open && dayReady && !list.length && <div className="rounded-2xl bg-white/[.03] p-4 text-sm text-slate-400">Everyone has a clock-in, leave or a decision for this day (or it is a rest day / public holiday).</div>}
      {open && list.length > 0 && <div className="divide-y divide-white/10">{list.map(({ person, pendingLeave }) => <div key={person.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
        <div className="min-w-0"><div className="font-bold text-white">{person.nickname}</div><div className="text-xs text-slate-500">{person.full_name}</div></div>
        {pendingLeave
          ? <span className="rounded-full bg-ember/15 px-3 py-1 text-xs font-bold text-ember">Cuti menunggu kelulusan · {pendingLeave.type}</span>
          : <div className="flex flex-wrap gap-1.5">{['MC', 'AL', 'UPL'].map((type) => <button key={type} type="button" className={`${btn} ${btnStyles[type]}`} onClick={() => openDialog({ kind: 'leave', person, date: selectedDate, type })}>{type}</button>)}<button type="button" className={`${btn} ${btnStyles.ABSENT}`} onClick={() => openDialog({ kind: 'mark', person, date: selectedDate })}>ABSENT</button></div>}
      </div>)}</div>}
    </section>

    <section className="min-w-0 rounded-[1.5rem] border border-white/10 bg-panel/80 p-4 shadow-glow backdrop-blur sm:p-5">
      <div className="mb-4 flex items-start justify-between gap-3">
        <div><h3 className="font-bold text-white">ABSENT records</h3><p className="mt-1 text-xs text-slate-500">Unauthorised absence (last {HISTORY_DAYS} days). Change to MC / AL / UPL / Present when staff give a reason (s60F: 48 hours). Payroll does not deduct ABSENT yet.</p></div>
        <span className="rounded-full bg-red-400/15 px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide text-red-200">{active.length} active</span>
      </div>
      {streaks.map((streak) => <div key={`${streak.staffId}-${streak.start}`} className="mb-3 flex gap-2 rounded-2xl border border-red-400/25 bg-red-500/10 p-3 text-sm text-red-100"><AlertTriangle size={16} className="mt-0.5 shrink-0" /><div><b>{nameOf(streak.staffId)}</b>: ABSENT {streak.days} working days in a row ({formatDate(`${streak.start}T00:00:00+08:00`)} – {formatDate(`${streak.end}T00:00:00+08:00`)}). Rujuk aliran AWOL (s15(2)).</div></div>)}
      <div className="divide-y divide-white/10">{active.map((row) => { const person = users.find((item) => item.id === row.staff_id) || { id: row.staff_id, nickname: 'Unknown staff' }; return <div key={row.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
        <div className="min-w-0"><div className="font-bold text-white">{person.nickname} · {formatDate(`${row.absence_date}T00:00:00+08:00`)}</div><div className="text-xs text-slate-500">{row.source === 'system' ? 'Auto (20:00)' : 'Set by admin'} · {row.reason}</div></div>
        <div className="flex flex-wrap gap-1.5">{['MC', 'AL', 'UPL', 'present'].map((type) => <button key={type} type="button" className={`${btn} ${btnStyles[type]}`} onClick={() => openDialog({ kind: 'resolve', person, date: row.absence_date, type, absence: row })}>{RESOLUTION_LABELS[type]}</button>)}</div>
      </div> })}</div>
      {!active.length && <div className="rounded-2xl bg-white/[.03] p-4 text-sm text-slate-400">No active ABSENT records.</div>}
    </section>

    {dialog && <div className="fixed inset-0 z-[60] grid place-items-center bg-black/75 p-4" role="dialog" aria-modal="true" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) setDialog(null) }}>
      <section className="w-full max-w-md rounded-[1.5rem] border border-white/10 bg-panel p-5 shadow-2xl">
        <h3 className="text-lg font-black text-white">{dialogTitle}</h3>
        <p className="mt-2 text-sm text-slate-300">{formatDate(`${dialog.date}T00:00:00+08:00`)}. {dialog.kind === 'mark'
          ? 'The staff member gets an Alert notification: unpaid day, inform Paan within 48 hours if they have an MC or reasonable cause.'
          : dialog.kind === 'leave'
            ? `Creates an Approved ${dialog.type} leave record ("${LEAVE_REASON}").`
            : dialog.type === 'present'
              ? 'Marks the day as present. Add the clock-in / clock-out records with the Add button if needed. The staff member gets an Announcement.'
              : `Creates an Approved ${dialog.type} leave record. The staff member gets an Announcement.`}</p>
        <label className="mt-4 grid gap-2 text-sm font-medium text-slate-200"><span>{dialog.kind === 'leave' ? 'Admin remark (optional)' : 'Reason (saved in the audit log)'}</span>
          <textarea rows="3" value={reason} onChange={(event) => setReason(event.target.value)} maxLength={500} className="w-full resize-none rounded-2xl border border-white/10 bg-ink/60 p-3.5 text-sm text-white outline-none focus:border-electric/70" placeholder={dialog.kind === 'resolve' ? 'Example: MC received on WhatsApp' : ''} /></label>
        {dialog.kind === 'mark' && <p className="mt-2 text-xs text-slate-500">The staff member can see this reason.</p>}
        {error && <div className="mt-3 rounded-2xl bg-red-400/10 p-3 text-sm text-red-100">{error}</div>}
        <div className="mt-5 grid grid-cols-2 gap-2">
          <button type="button" disabled={busy} onClick={() => setDialog(null)} className="inline-flex min-h-11 items-center justify-center rounded-2xl border border-white/10 bg-white/5 px-4 text-sm font-semibold text-white hover:bg-white/10 disabled:opacity-50">Cancel</button>
          <button type="button" disabled={busy} onClick={confirm} className="inline-flex min-h-11 items-center justify-center rounded-2xl bg-electric px-4 text-sm font-semibold text-ink hover:bg-white disabled:opacity-50">{busy ? 'Saving…' : 'Confirm'}</button>
        </div>
      </section>
    </div>}
  </>
}
