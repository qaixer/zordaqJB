import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { dateDays, daysInYear, leaveDays, leaveDaysByYear, getBalance, checkLeaveFits, checkLeaveEditFits, setPublicHolidays } from './leave.js'

const S = 'staff-1'
const leave = (type, start_date, end_date, status = 'Approved') => ({ staff_id: S, type, start_date, end_date, status })
const bal = (year, type, limit_days, opening_used = 0) => ({ staff_id: S, year, type, limit_days, opening_used })

afterEach(() => setPublicHolidays([]))

test('day counting', () => {
  assert.equal(dateDays('2026-12-30', '2027-01-02'), 4)
  assert.equal(daysInYear('2026-12-30', '2027-01-02', 2026, 'MC'), 2) // Wed, Thu
  assert.equal(daysInYear('2026-12-30', '2027-01-02', 2027, 'MC'), 2) // Fri, Sat
  assert.equal(daysInYear('2026-12-30', '2027-01-02', 2025, 'MC'), 0)
  assert.deepEqual(leaveDaysByYear('2026-12-30', '2027-01-02', 'MC'), { 2026: 2, 2027: 2 })
  assert.deepEqual(leaveDaysByYear('2026-03-02', '2026-03-04', 'AL'), { 2026: 3 })
})

test('AL and MC skip Sundays', () => {
  // Mon 2 Feb - Thu 12 Feb 2026: 11 calendar days, Sunday 8 Feb not counted
  assert.equal(leaveDays('2026-02-02', '2026-02-12', 'AL'), 10)
  assert.equal(leaveDays('2026-02-02', '2026-02-12', 'MC'), 10)
  // cross-year with a Sunday: Wed 30 Dec - Sun 3 Jan
  assert.deepEqual(leaveDaysByYear('2026-12-30', '2027-01-03', 'MC'), { 2026: 2, 2027: 2 })
})

test('AL and MC skip public holidays, UPL counts every day', () => {
  setPublicHolidays(['2026-02-17', '2026-02-18'])
  // Mon 16 - Sun 22 Feb: 7 days - CNY x2 - Sunday = 4
  assert.equal(leaveDays('2026-02-16', '2026-02-22', 'AL'), 4)
  assert.equal(leaveDays('2026-02-16', '2026-02-22', 'MC'), 4)
  assert.equal(leaveDays('2026-02-16', '2026-02-22', 'UPL'), 7)
})

test('replacement holiday for a Sunday holiday is skipped too', () => {
  setPublicHolidays(['2026-11-09']) // Deepavali replacement (8 Nov is a Sunday)
  // Sat 7 - Tue 10 Nov: Sat + Tue = 2
  assert.equal(leaveDays('2026-11-07', '2026-11-10', 'AL'), 2)
})

test('holidays reduce the balance deduction', () => {
  setPublicHolidays(['2026-02-17', '2026-02-18'])
  const b = getBalance([leave('AL', '2026-02-16', '2026-02-22')], S, 'AL', [bal(2026, 'AL', 16)], 2026)
  assert.equal(b.taken, 4)
  assert.equal(b.remaining, 12)
})

test('leave only on Sundays / holidays is refused as not needed', () => {
  setPublicHolidays(['2026-05-01'])
  assert.match(checkLeaveFits([], [bal(2026, 'AL', 16)], S, 'AL', '2026-02-22', '2026-02-22'), /all Sundays or public holidays/)
  assert.match(checkLeaveFits([], [bal(2026, 'MC', 14)], S, 'MC', '2026-05-01', '2026-05-01'), /all Sundays or public holidays/)
  assert.equal(checkLeaveFits([], [bal(2026, 'MC', 14)], S, 'MC', '2026-05-01', '2026-05-02'), '') // Sat counts
})

test('opening_used counts as used and keeps the old remaining balance', () => {
  // Adan 2026 AL: old limit 15 -> 16 with opening 1, 10 working days taken -> 5 left (same as before)
  const b = getBalance([leave('AL', '2026-02-02', '2026-02-12')], S, 'AL', [bal(2026, 'AL', 16, 1)], 2026)
  assert.equal(b.used, 11)
  assert.equal(b.remaining, 5)
  assert.equal(b.available, 5)
})

test('leave in other years does not reduce this year (old bug)', () => {
  const balances = [bal(2026, 'MC', 14), bal(2027, 'MC', 14)]
  const leaves = [leave('MC', '2026-05-04', '2026-05-06')]
  assert.equal(getBalance(leaves, S, 'MC', balances, 2027).remaining, 14)
  assert.equal(getBalance(leaves, S, 'MC', balances, 2026).remaining, 11)
})

test('cross-year leave is split by year', () => {
  const balances = [bal(2026, 'MC', 14), bal(2027, 'MC', 14)]
  const leaves = [leave('MC', '2026-12-30', '2027-01-02')]
  assert.equal(getBalance(leaves, S, 'MC', balances, 2026).taken, 2)
  assert.equal(getBalance(leaves, S, 'MC', balances, 2027).taken, 2)
})

test('AL from last year is usable until 31 Dec and used first', () => {
  const balances = [bal(2026, 'AL', 16, 1), bal(2027, 'AL', 16)]
  const leaves = [leave('AL', '2026-02-02', '2026-02-12'), leave('AL', '2027-03-01', '2027-03-03')]
  // 2026: 16 - 1 - 10 = 5 left, carried into 2027
  const b = getBalance(leaves, S, 'AL', balances, 2027)
  assert.equal(b.carry, 2) // 5 carried, 3 used from it
  assert.equal(b.carryYear, 2026)
  assert.equal(b.carryExpires, '2027-12-31')
  assert.equal(b.remaining, 16)
  assert.equal(b.available, 18)
})

test('AL carry is only one year (expires after 31 Dec)', () => {
  const balances = [bal(2026, 'AL', 16), bal(2027, 'AL', 16), bal(2028, 'AL', 16)]
  // 2026 unused (16) -> usable in 2027 only. 2027 takes 4 from the 2026 carry, 2027 own stays 16.
  const leaves = [leave('AL', '2027-01-05', '2027-01-08')]
  const b2028 = getBalance(leaves, S, 'AL', balances, 2028)
  assert.equal(b2028.carry, 16) // from 2027 (untouched), 2026 remainder is gone
  assert.equal(b2028.available, 32)
})

test('pending and rejected leave do not count', () => {
  const balances = [bal(2026, 'MC', 14)]
  const leaves = [leave('MC', '2026-05-04', '2026-05-06', 'Pending'), leave('MC', '2026-06-01', '2026-06-03', 'Rejected')]
  assert.equal(getBalance(leaves, S, 'MC', balances, 2026).remaining, 14)
})

test('checkLeaveFits checks each year separately', () => {
  const balances = [bal(2026, 'AL', 8, 7), bal(2027, 'AL', 8)] // 1 day left in 2026
  assert.equal(checkLeaveFits([], balances, S, 'AL', '2026-12-31', '2027-01-02'), '') // 1 in 2026 + 2 in 2027
  assert.match(checkLeaveFits([], balances, S, 'AL', '2026-12-30', '2027-01-02'), /2 AL days in 2026, but only 1 is left/)
  assert.match(checkLeaveFits([], [bal(2026, 'AL', 8)], S, 'AL', '2026-12-31', '2027-01-01'), /2027 balance has not been set up/)
  assert.equal(checkLeaveFits([], [], S, 'UPL', '2026-01-01', '2026-01-05'), '')
})

test('leaving staff: pro-rated limit, full limit kept, over-use reported', () => {
  // App passes the pro-rated AL as limit_days and keeps the full-year limit in full_limit.
  const row = { ...bal(2026, 'AL', 5), full_limit: 16, left_on: '2026-05-15' }
  const b = getBalance([leave('AL', '2026-02-02', '2026-02-12')], S, 'AL', [row], 2026) // 10 working days
  assert.equal(b.limit, 5)
  assert.equal(b.fullLimit, 16)
  assert.equal(b.leftOn, '2026-05-15')
  assert.equal(b.remaining, 0)
  assert.equal(b.over, 5)
  const unused = getBalance([leave('AL', '2026-02-02', '2026-02-03')], S, 'AL', [row], 2026)
  assert.equal(unused.remaining, 3)
  assert.equal(unused.over, 0)
})

test('missing balance row reports missing with zero limit', () => {
  const b = getBalance([], S, 'MC', [], 2026)
  assert.equal(b.missing, true)
  assert.equal(b.remaining, 0)
})

test('checkLeaveEditFits only blocks edits that use more days', () => {
  const original = { id: 'x', ...leave('AL', '2026-03-02', '2026-03-04') } // Mon-Wed, 3 days
  const leaves = [original, leave('AL', '2026-04-06', '2026-04-10')] // 5 more days: 8 used of limit 6
  const balances = [bal(2026, 'AL', 6), bal(2026, 'MC', 14)]
  assert.equal(checkLeaveEditFits(leaves, balances, original, 'AL', '2026-03-02', '2026-03-03'), '') // shorter
  assert.equal(checkLeaveEditFits(leaves, balances, original, 'AL', '2026-03-03', '2026-03-05'), '') // moved, same days
  assert.match(checkLeaveEditFits(leaves, balances, original, 'AL', '2026-03-02', '2026-03-05'), /only 1 is left/) // 4 > 3, 1 left
  assert.equal(checkLeaveEditFits(leaves, balances, original, 'MC', '2026-03-02', '2026-03-04'), '') // other type, room left
  assert.equal(checkLeaveEditFits(leaves, balances, original, 'UPL', '2026-03-02', '2026-03-10'), '')
  assert.match(checkLeaveEditFits(leaves, balances, original, 'AL', '2026-03-08', '2026-03-08'), /Sundays/)
})
