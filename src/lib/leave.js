// Leave balance rules (Employment Act 1955).
// - Leave days are counted per calendar year; a leave spanning 30 Dec - 2 Jan is split by year.
// - MC: limit - opening_used - MC days taken this year. No carry-over.
// - AL: no carry forward, but last year's unused AL can still be used until 31 Dec of this
//   year (s60E(2): leave must be taken within 12 months after the leave year). Leave taken
//   this year uses last year's remainder first, then this year's entitlement.
// - opening_used = leave already taken before the system was used (counts as used).

import { yearLocal } from './date.js'

const DAY_MS = 864e5

function toUtc(date) {
  return Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10)))
}

export function dateDays(start, end) {
  if (!start || !end || end < start) return 0
  return Math.round((toUtc(end) - toUtc(start)) / DAY_MS) + 1
}

export function daysInYear(start, end, year) {
  if (!start || !end) return 0
  const from = start > `${year}-01-01` ? start : `${year}-01-01`
  const to = end < `${year}-12-31` ? end : `${year}-12-31`
  return to < from ? 0 : dateDays(from, to)
}

export function leaveDaysByYear(start, end) {
  const result = {}
  if (!start || !end || end < start) return result
  for (let year = Number(start.slice(0, 4)); year <= Number(end.slice(0, 4)); year++) {
    const days = daysInYear(start, end, year)
    if (days) result[year] = days
  }
  return result
}

function takenInYear(leaves, staffId, type, year) {
  return leaves
    .filter((item) => item.staff_id === staffId && item.type === type && item.status === 'Approved')
    .reduce((total, item) => total + daysInYear(item.start_date, item.end_date, year), 0)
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
    return { limit, opening, taken, used, remaining, carry: 0, carryYear: null, carryExpires: null, available: remaining, missing: !own }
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
    result = { limit, opening, taken, used, remaining, carry, carryYear: y - 1, carryExpires: `${y}-12-31`, available: remaining + carry, missing: !row }
    carryIn = remaining
  }
  return result
}

/** Returns an error message if the leave does not fit the balance of each year it touches, else ''. */
export function checkLeaveFits(leaves, balances, staffId, type, start, end) {
  if (type === 'UPL') return ''
  for (const [year, days] of Object.entries(leaveDaysByYear(start, end))) {
    const balance = getBalance(leaves, staffId, type, balances, Number(year))
    if (balance.missing) return `${type} ${year} balance has not been set up yet. Ask the admin to open the Staff page, then try again.`
    if (days > balance.available) {
      const carryNote = balance.carry ? ` (including ${balance.carry} days of ${balance.carryYear} AL)` : ''
      return `This leave uses ${days} ${type} day${days === 1 ? '' : 's'} in ${year}, but only ${balance.available} ${balance.available === 1 ? 'is' : 'are'} left${carryNote}.`
    }
  }
  return ''
}
