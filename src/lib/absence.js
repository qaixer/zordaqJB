// Senarai "Tiada rekod hari ini" dan status ABSENT (tidak hadir tanpa kebenaran).
// Peraturan sama dengan fungsi SQL public.attendance_absence_candidates (migration
// 20261217120000_attendance_absences.sql). Ubah kedua-duanya bersama.
//
// Layak masuk senarai pada `date` (YYYY-MM-DD, waktu Malaysia):
// - profiles aktif, role 'staff';
// - date_joined diisi dan <= date, dan date_left kosong atau >= date (date_left = hari kerja terakhir);
// - hari kerja: bukan Ahad, bukan cuti umum verified;
// - tiada clock-in ('in') pada tarikh itu;
// - tiada cuti Approved meliputi tarikh itu;
// - tiada baris attendance_absences untuk tarikh itu (apa-apa status).
// Staff yang ada cuti Pending masuk senarai dengan pendingLeave (UI: "Cuti menunggu kelulusan"),
// dan TIDAK ditanda ABSENT secara automatik.

export const REST_DAY = 0 // Ahad, sama dengan payroll
export const DEFAULT_WORK_END = '18:00'
export const AWOL_MIN_DAYS = 3 // > 2 hari bekerja berturut-turut (s15(2))

function dayOfWeek(date) {
  return new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))).getUTCDay()
}

export function shiftDate(date, amount) {
  const d = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)) + amount))
  return d.toISOString().slice(0, 10)
}

/** Tarikh 'YYYY-MM-DD' waktu Malaysia bagi satu timestamp. */
export function malaysiaDate(timestamp) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kuala_Lumpur', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(timestamp))
}

/** Hari kerja: bukan Ahad dan bukan cuti umum (Set tarikh cuti umum verified). */
export function isWorkingDay(date, holidays = new Set()) {
  return dayOfWeek(date) !== REST_DAY && !holidays.has(date)
}

/** 'HH:MM' dari nilai kolum time ('18:00:00'). Fallback 18:00 jika kosong/tak sah. */
export function parseWorkEnd(value) {
  const match = /^(\d{1,2}):(\d{2})/.exec(String(value || ''))
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return DEFAULT_WORK_END
  return `${match[1].padStart(2, '0')}:${match[2]}`
}

/** Senarai dipapar untuk tarikh lepas, atau untuk hari ini selepas waktu tamat kerja. Tarikh depan: tidak. */
export function listIsOpen(date, today, nowTime, workEnd = DEFAULT_WORK_END) {
  if (date < today) return true
  if (date > today) return false
  return nowTime >= workEnd
}

function employedOn(employment, date) {
  if (!employment?.date_joined || employment.date_joined > date) return false
  return !employment.date_left || employment.date_left >= date
}

function covers(leave, date) {
  return leave.start_date <= date && leave.end_date >= date
}

/**
 * Staff tanpa rekod hadir pada `date`.
 * Pulangkan [{ person, pendingLeave }] (pendingLeave = baris leave_requests Pending, atau null).
 */
export function noRecordList({ users = [], date, attendance = [], leaves = [], absences = [], employment = {}, holidays = new Set() }) {
  if (!date || !isWorkingDay(date, holidays)) return []
  const clockedIn = new Set(attendance.filter((row) => row.type === 'in' && malaysiaDate(row.timestamp) === date).map((row) => row.staff_id))
  const hasAbsence = new Set(absences.filter((row) => row.absence_date === date).map((row) => row.staff_id))
  return users
    .filter((person) => person.role === 'staff' && person.is_active !== false)
    .filter((person) => employedOn(employment[person.id], date))
    .filter((person) => !clockedIn.has(person.id) && !hasAbsence.has(person.id))
    .filter((person) => !leaves.some((leave) => leave.staff_id === person.id && leave.status === 'Approved' && covers(leave, date)))
    .map((person) => ({ person, pendingLeave: leaves.find((leave) => leave.staff_id === person.id && leave.status === 'Pending' && covers(leave, date)) || null }))
}

/**
 * Amaran AWOL: rentetan ABSENT aktif pada hari kerja berturut-turut (Ahad dan cuti umum dilangkau,
 * tidak memutuskan rentetan). Pulangkan [{ staffId, start, end, days }] untuk rentetan >= minDays.
 */
export function awolStreaks(absences = [], holidays = new Set(), minDays = AWOL_MIN_DAYS) {
  const byStaff = new Map()
  for (const row of absences) {
    if (row.status !== 'absent') continue
    if (!byStaff.has(row.staff_id)) byStaff.set(row.staff_id, new Set())
    byStaff.get(row.staff_id).add(row.absence_date)
  }
  const result = []
  for (const [staffId, dates] of byStaff) {
    const sorted = [...dates].sort()
    let start = null
    let end = null
    let days = 0
    const flush = () => { if (days >= minDays) result.push({ staffId, start, end, days }) }
    for (const date of sorted) {
      if (end && nextWorkingDay(end, holidays) === date) { end = date; days++; continue }
      flush()
      start = date; end = date; days = 1
    }
    flush()
  }
  return result.sort((a, b) => b.end.localeCompare(a.end))
}

function nextWorkingDay(date, holidays) {
  let next = shiftDate(date, 1)
  for (let i = 0; i < 31 && !isWorkingDay(next, holidays); i++) next = shiftDate(next, 1)
  return next
}

export const RESOLUTION_LABELS = { MC: 'MC', AL: 'AL', UPL: 'UPL', present: 'Present' }
