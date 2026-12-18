import { useEffect, useMemo, useState } from 'react'
import { CalendarDays, Check, ChevronLeft, ChevronRight, Paperclip, Pencil, X } from 'lucide-react'
import { isSupabaseConfigured, supabase } from '../lib/supabase'
import { formatDate, todayLocal, yearLocal } from '../lib/date'
import { dateDays, getBalance, isNonWorkingDay } from '../lib/leave'
import { approvedDaysByType, approvedLeavesInYear, clockInDateSet, leaveDayMap, monthGrid, monthSummary, serviceLength, shiftMonth, staffLeaveYears } from '../lib/leaveCalendar'

// Colours per leave type. Approved = filled, Pending = dashed outline.
const TYPE_STYLE = {
  MC: { label: 'MC', name: 'Medical leave', chip: 'bg-red-400/15 text-red-200', approved: 'border-red-400/70 bg-red-500/30 text-red-50', pending: 'border-dashed border-red-400/70 text-red-200', dot: 'bg-red-400' },
  AL: { label: 'AL', name: 'Annual leave', chip: 'bg-lime/15 text-lime', approved: 'border-lime/70 bg-lime/25 text-lime', pending: 'border-dashed border-lime/70 text-lime', dot: 'bg-lime' },
  UPL: { label: 'UPL', name: 'Unpaid leave', chip: 'bg-ember/15 text-ember', approved: 'border-ember/70 bg-ember/25 text-ember', pending: 'border-dashed border-ember/70 text-ember', dot: 'bg-ember' },
}
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

function Card({ children, className = '' }) {
  return <section className={`min-w-0 rounded-[1.5rem] border border-white/10 bg-panel/80 p-4 sm:p-5 ${className}`}>{children}</section>
}

function Badge({ children, className = 'bg-white/10 text-slate-200' }) {
  return <span className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide ${className}`}>{children}</span>
}

function InfoRow({ label, children }) {
  return <div className="min-w-0"><div className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</div><div className="mt-1 break-words text-sm font-semibold text-white">{children || '—'}</div></div>
}

function BalanceCard({ type, balance, uplDays }) {
  const style = TYPE_STYLE[type]
  if (type === 'UPL') {
    return <Card><div className="flex items-center gap-2"><span className={`h-2.5 w-2.5 rounded-full ${style.dot}`} /><div className="font-bold text-white">{style.label} · {style.name}</div></div><div className="mt-4 text-3xl font-black text-white">{uplDays}<span className="ml-1 text-sm font-semibold text-slate-400">day{uplDays === 1 ? '' : 's'} taken</span></div><p className="mt-2 text-xs text-slate-500">No limit. Counted in calendar days.</p></Card>
  }
  const pct = balance.limit ? Math.min(100, Math.round((balance.used / balance.limit) * 100)) : 0
  return <Card>
    <div className="flex items-center gap-2"><span className={`h-2.5 w-2.5 rounded-full ${style.dot}`} /><div className="font-bold text-white">{style.label} · {style.name}</div></div>
    {balance.missing ? <p className="mt-4 text-sm text-ember">Balance not set up for this year.</p> : <>
      <div className="mt-4 grid grid-cols-3 gap-2 text-center">
        <div className="rounded-2xl bg-white/[.04] p-2"><div className="text-[11px] uppercase tracking-wide text-slate-500">Entitled</div><div className="text-xl font-black text-white">{balance.limit}</div></div>
        <div className="rounded-2xl bg-white/[.04] p-2"><div className="text-[11px] uppercase tracking-wide text-slate-500">Used</div><div className="text-xl font-black text-white">{balance.used}</div></div>
        <div className="rounded-2xl bg-white/[.04] p-2"><div className="text-[11px] uppercase tracking-wide text-slate-500">Left</div><div className={`text-xl font-black ${balance.remaining ? 'text-lime' : 'text-red-200'}`}>{balance.remaining}</div></div>
      </div>
      <div className="mt-3 h-2 overflow-hidden rounded-full bg-white/10"><div className={`h-full ${style.dot}`} style={{ width: `${pct}%` }} /></div>
      <div className="mt-2 grid gap-1 text-xs text-slate-500">
        {balance.opening ? <div>Incl. {balance.opening} day{balance.opening === 1 ? '' : 's'} taken before system</div> : null}
        {balance.carry ? <div className="text-lime">+{balance.carry} day{balance.carry === 1 ? '' : 's'} AL {balance.carryYear} · use by {formatDate(balance.carryExpires)} · total available {balance.available}</div> : null}
        {balance.leftOn ? <div className="text-ember">Pro-rated {balance.limit} of {balance.fullLimit} · left {formatDate(balance.leftOn)}</div> : null}
        {balance.over ? <div className="font-bold text-red-200">Over by {balance.over} day{balance.over === 1 ? '' : 's'}</div> : null}
      </div>
    </>}
  </Card>
}

function Stat({ label, value, hint, tone = 'text-white' }) {
  return <div className="rounded-2xl bg-white/[.04] p-3"><div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{label}</div><div className={`mt-1 text-2xl font-black ${tone}`}>{value}</div>{hint && <div className="mt-0.5 text-xs text-slate-500">{hint}</div>}</div>
}

function MonthSummary({ summary, attendanceState, isPastOrCurrent }) {
  const leaveParts = Object.entries(summary.leave).filter(([, days]) => days).map(([type, days]) => `${type} ${days}`)
  const leaveHint = [leaveParts.length ? leaveParts.join(' · ') : 'None', summary.totalPending ? `${summary.totalPending} pending` : '', summary.uplOffDays ? `+${summary.uplOffDays} UPL on Sun/holiday` : ''].filter(Boolean).join(' · ')
  const ready = attendanceState === 'ready'
  const failed = attendanceState === 'error'
  const presentHint = failed ? 'Could not load attendance' : ready ? [`of ${summary.expectedWork}`, summary.offDayWork ? `+${summary.offDayWork} on Sun/holiday` : '', summary.presentOnLeave ? `+${summary.presentOnLeave} on leave days` : ''].filter(Boolean).join(' · ') : 'Loading attendance'
  return <div className="mt-4 grid grid-cols-2 gap-2 lg:grid-cols-5">
    <Stat label="Working days" value={summary.workingDays} hint="Mon–Sat, excl. public holidays" />
    <Stat label="Leave (approved)" value={summary.totalLeave} hint={leaveHint} tone={summary.totalLeave ? 'text-ember' : 'text-white'} />
    <Stat label="Work days (excl. leave)" value={summary.expectedWork} hint="Working days minus leave" />
    <Stat label="Present (clock-in)" value={ready ? summary.present : failed ? '—' : '…'} hint={presentHint} tone="text-lime" />
    <Stat label="No clock-in, no leave" value={failed || (ready && !isPastOrCurrent) ? '—' : ready ? summary.absent : '…'} hint={failed ? 'Could not load attendance' : 'Working days before today'} tone={ready && summary.absent ? 'text-red-200' : 'text-white'} />
  </div>
}

// Clock-in dates for one staff member between `from` and `to` (the whole calendar grid).
// Fetched per month because the app-wide attendance list may not reach old months.
function useClockInDates(person, from, to, fallbackAttendance) {
  const [state, setState] = useState({ key: '', status: 'loading', dates: new Set() })
  const key = `${person.id}:${from}:${to}`
  const fallback = isSupabaseConfigured ? null : fallbackAttendance // only demo mode reads the app-wide list
  useEffect(() => {
    if (!isSupabaseConfigured) { setState({ key, status: 'ready', dates: clockInDateSet(fallback, person.id) }); return undefined }
    let cancelled = false
    setState({ key, status: 'loading', dates: new Set() })
    supabase.from('attendance').select('staff_id, type, timestamp').eq('staff_id', person.id).eq('type', 'in')
      .gte('timestamp', `${from}T00:00:00+08:00`).lt('timestamp', `${shiftDay(to, 1)}T00:00:00+08:00`)
      .then(({ data, error }) => {
        if (cancelled) return
        if (error) setState({ key, status: 'error', dates: new Set() })
        else setState({ key, status: 'ready', dates: clockInDateSet(data, person.id) })
      })
    return () => { cancelled = true }
  }, [key, person.id, from, to, fallback])
  return state.key === key ? state : { key, status: 'loading', dates: new Set() }
}

function shiftDay(date, amount) {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + amount)
  return d.toISOString().slice(0, 10)
}

function LeaveCalendar({ person, leaves, holidayNames, month, setMonth, employment, attendance }) {
  const today = todayLocal()
  const weeks = useMemo(() => monthGrid(month), [month])
  const from = weeks[0][0].date
  const to = weeks.at(-1)[6].date
  const byDate = useMemo(() => leaveDayMap(leaves, person.id, from, to), [leaves, person.id, from, to])
  const title = new Intl.DateTimeFormat('en-MY', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${month}-01T00:00:00Z`))
  const clockIns = useClockInDates(person, from, to, attendance)
  const summary = useMemo(() => monthSummary({ leaves, staffId: person.id, month, clockInDates: clockIns.dates, today, joined: employment?.date_joined || null, left: employment?.date_left || null }),
    [leaves, person.id, month, clockIns.dates, today, employment, holidayNames]) // holidayNames: re-count once public holidays load
  return <Card>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-2"><CalendarDays size={18} className="text-electric" /><h3 className="font-bold text-white">Leave calendar</h3></div>
      <div className="flex items-center gap-1">
        <button type="button" aria-label="Previous month" onClick={() => setMonth(shiftMonth(month, -1))} className="rounded-xl p-2 text-slate-300 hover:bg-white/5"><ChevronLeft size={18} /></button>
        <div className="min-w-[9rem] text-center text-sm font-bold text-white">{title}</div>
        <button type="button" aria-label="Next month" onClick={() => setMonth(shiftMonth(month, 1))} className="rounded-xl p-2 text-slate-300 hover:bg-white/5"><ChevronRight size={18} /></button>
        <button type="button" onClick={() => setMonth(today.slice(0, 7))} className="ml-1 rounded-xl border border-white/10 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-white/5">Today</button>
      </div>
    </div>
    <MonthSummary summary={summary} attendanceState={clockIns.status} isPastOrCurrent={`${month}-01` <= today} />
    <div className="mt-4 grid grid-cols-7 gap-1 text-center text-[11px] font-bold uppercase tracking-wide text-slate-500">{WEEKDAYS.map((day) => <div key={day}>{day}</div>)}</div>
    <div className="mt-1 grid gap-1">
      {weeks.map((week) => <div key={week[0].date} className="grid grid-cols-7 gap-1">
        {week.map((day) => {
          const items = byDate[day.date] || []
          const leave = items[0]
          const holiday = holidayNames[day.date]
          const offDay = isNonWorkingDay(day.date)
          const style = leave ? TYPE_STYLE[leave.type] : null
          // AL/MC skip Sundays and public holidays, so those days are shown faded inside the leave.
          const notDeducted = Boolean(leave) && offDay && leave.type !== 'UPL'
          const cellStyle = style ? `${leave.status === 'Approved' ? style.approved : style.pending}${notDeducted ? ' opacity-45' : ''}` : offDay ? 'border-transparent bg-white/[.02] text-slate-600' : 'border-white/5 bg-white/[.03] text-slate-300'
          const tip = [formatDate(day.date), holiday, day.weekday === 0 ? 'Sunday (rest day)' : '', ...items.map((item) => `${item.type} · ${item.status}${item.reason ? ` · ${item.reason}` : ''}`), notDeducted ? 'Not deducted (Sunday / public holiday)' : ''].filter(Boolean).join('\n')
          return <div key={day.date} title={tip} className={`relative flex min-h-[3.25rem] flex-col rounded-xl border p-1 text-left sm:min-h-[4rem] sm:p-1.5 ${cellStyle} ${day.inMonth ? '' : 'opacity-35'} ${day.date === today ? 'ring-2 ring-electric' : ''}`}>
            <div className="flex items-start justify-between gap-1"><span className="flex items-center gap-0.5 text-xs font-bold">{Number(day.date.slice(8, 10))}{clockIns.dates.has(day.date) && <Check size={12} className="text-lime" aria-label="Clocked in" />}</span>{holiday && <span className="mt-0.5 h-1.5 w-1.5 shrink-0 rounded-full bg-electric" />}</div>
            {leave && <div className="mt-auto truncate text-[10px] font-black uppercase sm:text-[11px]">{leave.type}{leave.status === 'Pending' ? <span className="hidden font-semibold normal-case sm:inline"> · pending</span> : null}</div>}
            {!leave && holiday && <div className="mt-auto hidden truncate text-[10px] text-electric/80 sm:block">{holiday}</div>}
          </div>
        })}
      </div>)}
    </div>
    <div className="mt-4 flex flex-wrap gap-x-4 gap-y-2 text-xs text-slate-400">
      {Object.entries(TYPE_STYLE).map(([type, style]) => <span key={type} className="inline-flex items-center gap-1.5"><span className={`h-3 w-3 rounded border ${style.approved}`} />{type}</span>)}
      <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded border border-dashed border-slate-400" />Pending</span>
      <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded bg-white/10" />Sunday / public holiday (faded inside AL/MC = not deducted)</span>
      <span className="inline-flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-electric" />Public holiday</span>
      <span className="inline-flex items-center gap-1.5"><Check size={12} className="text-lime" />Clocked in</span>
    </div>
  </Card>
}

// Same calendar + month summary as the admin panel, for the staff's own My Leave page.
export function StaffLeaveCalendar({ person, leaves, holidays = [], employment = {}, attendance = [] }) {
  const [month, setMonth] = useState(() => todayLocal().slice(0, 7))
  const holidayNames = useMemo(() => Object.fromEntries(holidays.map((row) => [row.holiday_date, row.name || 'Public holiday'])), [holidays])
  return <LeaveCalendar person={person} leaves={leaves} holidayNames={holidayNames} month={month} setMonth={setMonth} employment={employment} attendance={attendance} />
}

export default function StaffDetailPanel({ person, employment = {}, leaves, balances, holidays = [], attendance = [], editorOpen = false, onClose, onEdit, onEditLeave, onOpenAttachment }) {
  const currentYear = yearLocal()
  const [year, setYear] = useState(currentYear)
  const [month, setMonth] = useState(() => todayLocal().slice(0, 7))
  const isStaff = person.role === 'staff'
  const years = useMemo(() => staffLeaveYears(leaves, balances, person.id, currentYear), [leaves, balances, person.id, currentYear])
  const holidayNames = useMemo(() => Object.fromEntries(holidays.map((row) => [row.holiday_date, row.name || 'Public holiday'])), [holidays])
  const approved = useMemo(() => approvedLeavesInYear(leaves, person.id, year), [leaves, person.id, year, holidays])
  const totals = useMemo(() => approvedDaysByType(leaves, person.id, year), [leaves, person.id, year, holidays])
  const pending = useMemo(() => leaves.filter((item) => item.staff_id === person.id && item.status === 'Pending').length, [leaves, person.id])
  const mc = getBalance(leaves, person.id, 'MC', balances, year)
  const al = getBalance(leaves, person.id, 'AL', balances, year)

  useEffect(() => {
    if (editorOpen) return undefined // Escape belongs to the Edit staff modal on top
    function onKey(event) { if (event.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose, editorOpen])

  function changeYear(value) {
    const next = Number(value)
    setYear(next)
    setMonth(next === currentYear ? todayLocal().slice(0, 7) : `${next}-01`)
  }

  const joined = employment.date_joined
  const left = employment.date_left
  return <div className="fixed inset-0 z-50 overflow-y-auto bg-black/70 p-2 sm:p-4" onClick={(event) => { if (event.target === event.currentTarget) onClose() }}>
    <div role="dialog" aria-modal="true" aria-label={`${person.nickname} details`} className="mx-auto grid w-full max-w-5xl gap-4 rounded-[1.75rem] border border-white/10 bg-ink p-3 shadow-glow sm:p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <div className="grid h-12 w-12 shrink-0 place-items-center rounded-full bg-electric/15 text-lg font-black text-electric">{person.nickname?.slice(0, 1).toUpperCase()}</div>
          <div className="min-w-0"><h2 className="truncate text-xl font-black text-white">{person.nickname}</h2><div className="truncate text-sm text-slate-400">{person.full_name}</div></div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <button type="button" onClick={() => onEdit(person)} className="inline-flex min-h-9 items-center gap-2 rounded-2xl border border-white/10 bg-white/5 px-3 text-sm font-semibold text-white hover:bg-white/10"><Pencil size={14} /> Edit</button>
          <button type="button" aria-label="Close" onClick={onClose} className="rounded-xl p-2 text-slate-400 hover:bg-white/5"><X size={20} /></button>
        </div>
      </div>

      <Card>
        <div className="flex flex-wrap gap-2"><Badge className="bg-electric/15 text-electric">{person.role}</Badge><Badge className={person.is_active ? 'bg-lime/15 text-lime' : 'bg-red-400/15 text-red-200'}>{person.is_active ? 'Active' : 'Deactivated'}</Badge>{left && <Badge className="bg-ember/15 text-ember">Left {formatDate(left)}</Badge>}{pending > 0 && <Badge className="bg-ember/15 text-ember">{pending} pending leave</Badge>}</div>
        <div className="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
          <InfoRow label="Full name">{person.full_name}</InfoRow>
          <InfoRow label="Nickname">{person.nickname}</InfoRow>
          <InfoRow label="Email">{person.email}</InfoRow>
          <InfoRow label="Account created">{person.created_at ? formatDate(person.created_at) : ''}</InfoRow>
          {isStaff && <InfoRow label="Date joined">{joined ? formatDate(joined) : <span className="text-ember">Not set</span>}</InfoRow>}
          {isStaff && <InfoRow label="Date left">{left ? formatDate(left) : ''}</InfoRow>}
          {isStaff && <InfoRow label="Length of service">{serviceLength(joined, left, todayLocal())}</InfoRow>}
        </div>
      </Card>

      {isStaff && <>
        <div className="flex flex-wrap items-center justify-between gap-3 px-1">
          <h3 className="text-lg font-black text-white">Leave {year}</h3>
          <label className="flex items-center gap-2 text-sm text-slate-400">Year
            <select value={year} onChange={(event) => changeYear(event.target.value)} className="min-h-9 rounded-xl border border-white/10 bg-ink/60 px-3 text-sm text-white outline-none focus:border-electric/70">{years.map((y) => <option key={y} value={y}>{y}</option>)}</select>
          </label>
        </div>
        <div className="grid gap-4 md:grid-cols-3">
          <BalanceCard type="AL" balance={al} />
          <BalanceCard type="MC" balance={mc} />
          <BalanceCard type="UPL" uplDays={totals.UPL} />
        </div>

        <LeaveCalendar person={person} leaves={leaves} holidayNames={holidayNames} month={month} setMonth={setMonth} employment={employment} attendance={attendance} />

        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-bold text-white">Approved leave · {year}</h3><div className="text-xs text-slate-500">AL {totals.AL} · MC {totals.MC} · UPL {totals.UPL} day(s)</div></div>
          {approved.length ? <div className="mt-4 overflow-x-auto"><table className="w-full min-w-[34rem] text-left text-sm">
            <thead className="border-b border-white/10 text-xs uppercase tracking-wide text-slate-500"><tr><th className="pb-2 pr-3">Type</th><th className="pb-2 pr-3">Dates</th><th className="pb-2 pr-3">Days</th><th className="pb-2 pr-3">Reason</th>{onEditLeave && <th className="pb-2 text-right">Actions</th>}</tr></thead>
            <tbody className="divide-y divide-white/5">{approved.map((item) => {
              const spans = item.start_date.slice(0, 4) !== item.end_date.slice(0, 4)
              const calendarDays = dateDays(item.start_date, item.end_date)
              return <tr key={item.id} className="align-top">
                <td className="py-3 pr-3"><Badge className={TYPE_STYLE[item.type]?.chip}>{item.type}</Badge></td>
                <td className="whitespace-nowrap py-3 pr-3 text-white">{item.start_date === item.end_date ? formatDate(item.start_date) : `${formatDate(item.start_date)} – ${formatDate(item.end_date)}`}</td>
                <td className="whitespace-nowrap py-3 pr-3 text-white">{item.daysInYear}{spans ? <span className="text-xs text-slate-500"> in {year}</span> : null}{item.type !== 'UPL' && calendarDays > item.daysInYear && !spans ? <div className="text-xs text-slate-500">{calendarDays - item.daysInYear} Sun/holiday not counted</div> : null}</td>
                <td className="py-3 pr-3 text-slate-300">{item.reason || '—'}{item.remark ? <div className="text-xs text-slate-500">Admin: {item.remark}</div> : null}{item.attachment_name && onOpenAttachment ? <button type="button" onClick={() => onOpenAttachment(item.attachment_name)} className="mt-1 inline-flex items-center gap-1 text-xs font-semibold text-electric hover:underline"><Paperclip size={12} /> View attachment</button> : null}</td>
                {onEditLeave && <td className="py-3 text-right"><button type="button" onClick={() => onEditLeave(item)} className="inline-flex min-h-8 items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-2.5 text-xs font-semibold text-white hover:bg-white/10"><Pencil size={12} /> Edit</button></td>}
              </tr>
            })}</tbody>
          </table></div> : <p className="mt-4 text-sm text-slate-500">No approved leave in {year}.</p>}
        </Card>
      </>}
    </div>
  </div>
}
