// Helpers for the Staff detail panel: month calendar grid and per-staff leave lists.
// Pure functions (no Supabase, no React) so they can be unit tested.

import { daysInYear, isNonWorkingDay } from './leave.js'

const DAY_MS = 864e5
export const CALENDAR_LEAVE_TYPES = ['MC', 'AL', 'UPL']
const SHOWN_STATUSES = new Set(['Approved', 'Pending'])

function toUtc(date) {
  return Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))
}

function fromUtc(ms) {
  return new Date(ms).toISOString().slice(0, 10)
}

/** 'YYYY-MM' of the month before/after `month` ('YYYY-MM'). */
export function shiftMonth(month, amount) {
  const year = Number(month.slice(0, 4))
  const index = Number(month.slice(5, 7)) - 1 + amount
  const d = new Date(Date.UTC(year, index, 1))
  return d.toISOString().slice(0, 7)
}

/**
 * Weeks (Monday first, Sunday last) covering `month` ('YYYY-MM').
 * Each day: { date: 'YYYY-MM-DD', inMonth, weekday } where weekday 0 = Sunday.
 */
export function monthGrid(month) {
  const first = toUtc(`${month}-01`)
  const nextMonth = toUtc(`${shiftMonth(month, 1)}-01`)
  const offset = (new Date(first).getUTCDay() + 6) % 7 // days back to Monday
  const weeks = []
  for (let ms = first - offset * DAY_MS; ms < nextMonth; ms += 7 * DAY_MS) {
    const week = []
    for (let i = 0; i < 7; i++) {
      const dayMs = ms + i * DAY_MS
      const date = fromUtc(dayMs)
      week.push({ date, inMonth: date.slice(0, 7) === month, weekday: new Date(dayMs).getUTCDay() })
    }
    weeks.push(week)
  }
  return weeks
}

/**
 * Map of date -> leaves on that date for one staff member, between `from` and `to` (inclusive).
 * Only Approved and Pending leave is shown; Approved sorts first.
 */
export function leaveDayMap(leaves, staffId, from, to) {
  const map = {}
  for (const item of leaves || []) {
    if (item.staff_id !== staffId || !SHOWN_STATUSES.has(item.status)) continue
    if (!item.start_date || !item.end_date || item.end_date < item.start_date) continue
    const start = item.start_date > from ? item.start_date : from
    const end = item.end_date < to ? item.end_date : to
    for (let ms = toUtc(start); ms <= toUtc(end); ms += DAY_MS) {
      const date = fromUtc(ms)
      ;(map[date] ||= []).push(item)
    }
  }
  for (const list of Object.values(map)) list.sort((a, b) => (a.status === 'Approved' ? 0 : 1) - (b.status === 'Approved' ? 0 : 1))
  return map
}

/** Approved leave of one staff member that touches `year`, newest first, with days counted in that year. */
export function approvedLeavesInYear(leaves, staffId, year) {
  return (leaves || [])
    .filter((item) => item.staff_id === staffId && item.status === 'Approved' && item.start_date <= `${year}-12-31` && item.end_date >= `${year}-01-01`)
    .map((item) => ({ ...item, daysInYear: daysInYear(item.start_date, item.end_date, year, item.type) }))
    .sort((a, b) => (a.start_date < b.start_date ? 1 : a.start_date > b.start_date ? -1 : 0))
}

/** Total Approved days per type in `year` (AL/MC working days, UPL calendar days). */
export function approvedDaysByType(leaves, staffId, year) {
  const totals = Object.fromEntries(CALENDAR_LEAVE_TYPES.map((type) => [type, 0]))
  for (const item of approvedLeavesInYear(leaves, staffId, year)) totals[item.type] = (totals[item.type] || 0) + item.daysInYear
  return totals
}

/** Years to offer in the year picker: this year, plus any year with a balance row or leave for the staff member. */
export function staffLeaveYears(leaves, balances, staffId, currentYear) {
  const years = new Set([Number(currentYear)])
  for (const row of balances || []) if (row.staff_id === staffId) years.add(Number(row.year))
  for (const item of leaves || []) {
    if (item.staff_id !== staffId || !item.start_date || !item.end_date) continue
    for (let y = Number(item.start_date.slice(0, 4)); y <= Number(item.end_date.slice(0, 4)); y++) years.add(y)
  }
  return [...years].filter(Number.isFinite).sort((a, b) => b - a)
}

/** "2 yrs 3 mths" between date_joined and date_left (or today). '' when not set. */
export function serviceLength(joined, left, today) {
  if (!joined) return ''
  const end = left && left < today ? left : today
  if (end < joined) return ''
  let months = (Number(end.slice(0, 4)) - Number(joined.slice(0, 4))) * 12 + Number(end.slice(5, 7)) - Number(joined.slice(5, 7))
  if (Number(end.slice(8, 10)) < Number(joined.slice(8, 10))) months--
  const years = Math.floor(months / 12)
  const rest = months % 12
  const parts = []
  if (years) parts.push(`${years} yr${years === 1 ? '' : 's'}`)
  if (rest || !years) parts.push(`${rest} mth${rest === 1 ? '' : 's'}`)
  return parts.join(' ')
}

/**
 * Summary for one staff member and one month ('YYYY-MM').
 * - workingDays: Mon-Sat that are not public holidays, inside the employment period (date_joined .. date_left).
 * - leave[type]: Approved days in the month. AL/MC count working days only, UPL counts calendar days (same as balances).
 * - pending: Pending leave days in the month, counted the same way.
 * - leaveOnWorkingDays: working days covered by Approved leave of any type.
 * - expectedWork: workingDays - leaveOnWorkingDays (days the staff member should be at work).
 * - present: working days with a clock-in. offDayWork: Sundays/public holidays with a clock-in.
 * - absent: working days before `today` (today is not over yet) with no clock-in and no Approved leave.
 * `clockInDates` is a Set of 'YYYY-MM-DD' (Malaysia time) with at least one clock-in.
 */
export function monthSummary({ leaves, staffId, month, clockInDates = new Set(), today, joined = null, left = null }) {
  const first = `${month}-01`
  const last = fromUtc(toUtc(`${shiftMonth(month, 1)}-01`) - DAY_MS)
  const byDate = leaveDayMap(leaves, staffId, first, last)
  const leave = Object.fromEntries(CALENDAR_LEAVE_TYPES.map((type) => [type, 0]))
  const pending = Object.fromEntries(CALENDAR_LEAVE_TYPES.map((type) => [type, 0]))
  let workingDays = 0
  let leaveOnWorkingDays = 0
  let present = 0
  let offDayWork = 0
  let absent = 0
  for (let ms = toUtc(first); ms <= toUtc(last); ms += DAY_MS) {
    const date = fromUtc(ms)
    const employed = (!joined || date >= joined) && (!left || date <= left)
    const offDay = isNonWorkingDay(date)
    const items = byDate[date] || []
    for (const item of items) {
      if (item.type !== 'UPL' && offDay) continue
      if (item.status === 'Approved') leave[item.type] = (leave[item.type] || 0) + 1
      else pending[item.type] = (pending[item.type] || 0) + 1
    }
    const clockedIn = clockInDates.has(date)
    if (offDay) { if (clockedIn) offDayWork++; continue }
    if (!employed) continue
    workingDays++
    const onLeave = items.some((item) => item.status === 'Approved')
    if (onLeave) leaveOnWorkingDays++
    if (clockedIn) present++
    else if (!onLeave && today && date < today) absent++
  }
  const totalLeave = Object.values(leave).reduce((sum, days) => sum + days, 0)
  const totalPending = Object.values(pending).reduce((sum, days) => sum + days, 0)
  return { workingDays, leave, totalLeave, pending, totalPending, leaveOnWorkingDays, expectedWork: workingDays - leaveOnWorkingDays, present, offDayWork, absent }
}

/** Set of 'YYYY-MM-DD' (Malaysia time) on which `staffId` has a clock-in record. */
export function clockInDateSet(attendance, staffId) {
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit' })
  const dates = new Set()
  for (const item of attendance || []) if (item.staff_id === staffId && item.type === 'in' && item.timestamp) dates.add(fmt.format(new Date(item.timestamp)))
  return dates
}
