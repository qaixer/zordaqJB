// Leave balance rules (Employment Act 1955).
// - Leave days are counted per calendar year; a leave spanning 30 Dec - 2 Jan is split by year.
// - MC: limit - opening_used - MC days taken this year. No carry-over.
// - AL: no carry forward, but last year's unused AL can still be used until 31 Dec of this
//   year (s60E(2): leave must be taken within 12 months after the leave year). Leave taken
//   this year uses last year's remainder first, then this year's entitlement.
// - opening_used = leave already taken before the system was used (counts as used).
// - AL and MC count working days only: Sundays (rest day) and public holidays inside the
//   leave are not deducted (Employment Act 1955 s60D/s60E). UPL counts calendar days,
//   matching the payroll's calendar-day UPL deduction.

import { yearLocal } from './date.js'

const DAY_MS = 864e5
export const REST_DAY = 0 // Sunday, same as the payroll system
const WORKING_DAY_TYPES = new Set(['AL', 'MC'])

let publicHolidays = new Set()

/** Set the public holiday dates ('YYYY-MM-DD') used when counting AL/MC days. */
export function setPublicHolidays(dates) {
  publicHolidays = new Set(dates || [])
}

function toUtc(date) {
  return Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))
}

function fromUtc(ms) {
  return new Date(ms).toISOString().slice(0, 10)
}

export function dateDays(start, end) {
  if (!start || !end || end < start) return 0
  return Math.round((toUtc(end) - toUtc(start)) / DAY_MS) + 1
}

/** True when the date is not deducted from AL/MC: a Sunday or a public holiday. */
export function isNonWorkingDay(date) {
  return new Date(toUtc(date)).getUTCDay() === REST_DAY || publicHolidays.has(date)
}

/** Days of the leave that fall in `year`. AL/MC skip Sundays and public holidays; other types count every day. */
export function daysInYear(start, end, year, type) {
  if (!start || !end) return 0
  const from = start > `${year}-01-01` ? start : `${year}-01-01`
  const to = end < `${year}-12-31` ? end : `${year}-12-31`
  if (to < from) return 0
  if (!WORKING_DAY_TYPES.has(type)) return dateDays(from, to)
  let count = 0
  for (let ms = toUtc(from); ms <= toUtc(to); ms += DAY_MS) if (!isNonWorkingDay(fromUtc(ms))) count++
  return count
}

export function leaveDaysByYear(start, end, type) {
  const result = {}
  if (!start || !end || end < start) return result
  for (let year = Number(start.slice(0, 4)); year <= Number(end.slice(0, 4)); year++) {
    const days = daysInYear(start, end, year, type)
    if (days) result[year] = days
  }
  return result
}

/** Days deducted for a leave (AL/MC: working days only). */
export function leaveDays(start, end, type) {
  return Object.values(leaveDaysByYear(start, end, type)).reduce((total, days) => total + days, 0)
}

function takenInYear(leaves, staffId, type, year) {
  return leaves
    .filter((item) => item.staff_id === staffId && item.type === type && item.status === 'Approved')
    .reduce((total, item) => total + daysInYear(item.start_date, item.end_date, year, type), 0)
}

function balanceRow(balances, staffId, type, year) {
  return balances.find((item) => item.staff_id === staffId && Number(item.year) === Number(year) && item.type === type)
}

/**
 * Balance for one staff member, leave type and year.
 * used = opening_used + days taken from this year's entitlement.
 * carry / carryExpires: last year's AL still usable this year (AL only).
 * available = remaining + carry (what can still be applied for).
 */
export function getBalance(leaves, staffId, type, balances = [], year = yearLocal()) {
  if (type === 'UPL') return { limit: null, used: 0, remaining: null, carry: 0, available: null, missing: false }
  const own = balanceRow(balances, staffId, type, year)
  if (type === 'MC') {
    const limit = own ? Number(own.limit_days) : 0
    const opening = own ? Number(own.opening_used || 0) : 0
    const taken = takenInYear(leaves, staffId, type, year)
    const used = opening + taken
    const remaining = Math.max(0, limit - used)
    return { limit, opening, taken, used, remaining, carry: 0, carryYear: null, carryExpires: null, available: remaining, missing: !own, fullLimit: limit, leftOn: null, over: Math.max(0, used - limit) }
  }

  // AL: walk forward from the staff member's first balance year so carry-over is exact.
  const years = balances.filter((item) => item.staff_id === staffId && item.type === 'AL').map((item) => Number(item.year))
  const firstYear = years.length ? Math.min(...years, year) : year
  let carryIn = 0
  let result = null
  for (let y = firstYear; y <= year; y++) {
    const row = balanceRow(balances, staffId, 'AL', y)
    const limit = row ? Number(row.limit_days) : 0
    const opening = row ? Number(row.opening_used || 0) : 0
    const taken = takenInYear(leaves, staffId, 'AL', y)
    const fromCarry = Math.min(carryIn, taken)
    const ownTaken = taken - fromCarry
    const used = opening + ownTaken
    const remaining = Math.max(0, limit - used)
    const carry = carryIn - fromCarry
    result = {
      limit, opening, taken, used, remaining, carry, carryYear: y - 1, carryExpires: `${y}-12-31`, available: remaining + carry, missing: !row,
      // Staff leaving this year: limit is the pro-rated AL (s60E(1A)); fullLimit is the full-year limit.
      fullLimit: row?.full_limit != null ? Number(row.full_limit) : limit,
      leftOn: row?.left_on || null,
      over: Math.max(0, used - limit), // AL taken beyond the (pro-rated) entitlement
    }
    carryIn = remaining
  }
  return result
}

/** Returns an error message if the leave does not fit the balance of each year it touches, else ''. */
export function checkLeaveFits(leaves, balances, staffId, type, start, end) {
  if (type === 'UPL') return ''
  const byYear = leaveDaysByYear(start, end, type)
  if (start && end && end >= start && !Object.keys(byYear).length) return `These dates are all Sundays or public holidays, so no ${type} is needed.`
  for (const [year, days] of Object.entries(byYear)) {
    const balance = getBalance(leaves, staffId, type, balances, Number(year))
    if (balance.missing) return `${type} ${year} balance has not been set up yet. Ask the admin to open the Staff page, then try again.`
    if (days > balance.available) {
      const carryNote = balance.carry ? ` (including ${balance.carry} days of ${balance.carryYear} AL)` : ''
      return `This leave uses ${days} ${type} day${days === 1 ? '' : 's'} in ${year}, but only ${balance.available} ${balance.available === 1 ? 'is' : 'are'} left${carryNote}.`
    }
  }
  return ''
}

/**
 * Balance check for an admin edit of an existing leave. Blocks only when the edit uses MORE days of a
 * type in a year than the original leave did, so a staff member who is already over the limit (for
 * example pro-rated AL after leaving) can still have dates corrected or shortened.
 */
export function checkLeaveEditFits(leaves, balances, original, type, start, end) {
  if (type === 'UPL') return ''
  const others = leaves.filter((item) => item.id !== original.id)
  const byYear = leaveDaysByYear(start, end, type)
  if (start && end && end >= start && !Object.keys(byYear).length) return `These dates are all Sundays or public holidays, so no ${type} is needed.`
  const before = original.type === type && original.status === 'Approved' ? leaveDaysByYear(original.start_date, original.end_date, type) : {}
  for (const [year, days] of Object.entries(byYear)) {
    if (days <= (before[year] || 0)) continue
    const balance = getBalance(others, original.staff_id, type, balances, Number(year))
    if (balance.missing) return `${type} ${year} balance has not been set up yet. Ask the admin to open the Staff page, then try again.`
    if (days > balance.available) return `This change uses ${days} ${type} day${days === 1 ? '' : 's'} in ${year}, but only ${balance.available} ${balance.available === 1 ? 'is' : 'are'} left.`
  }
  return ''
}
