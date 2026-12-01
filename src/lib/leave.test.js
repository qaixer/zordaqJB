import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dateDays, daysInYear, leaveDaysByYear, getBalance, checkLeaveFits } from './leave.js'

const S = 'staff-1'
const leave = (type, start_date, end_date, status = 'Approved') => ({ staff_id: S, type, start_date, end_date, status })
const bal = (year, type, limit_days, opening_used = 0) => ({ staff_id: S, year, type, limit_days, opening_used })

test('day counting', () => {
  assert.equal(dateDays('2026-12-30', '2027-01-02'), 4)
  assert.equal(daysInYear('2026-12-30', '2027-01-02', 2026), 2)
  assert.equal(daysInYear('2026-12-30', '2027-01-02', 2027), 2)
  assert.equal(daysInYear('2026-12-30', '2027-01-02', 2025), 0)
  assert.deepEqual(leaveDaysByYear('2026-12-30', '2027-01-02'), { 2026: 2, 2027: 2 })
  assert.deepEqual(leaveDaysByYear('2026-03-01', '2026-03-03'), { 2026: 3 })
  assert.equal(dateDays('2026-03-08', '2026-03-09'), 2) // across a DST-free zone, still exact
})

test('opening_used counts as used and keeps the old remaining balance', () => {
  // Adan 2026 AL: old limit 15 -> 16 with opening 1, 10 days taken -> 5 left (same as before)
  const b = getBalance([leave('AL', '2026-02-01', '2026-02-10')], S, 'AL', [bal(2026, 'AL', 16, 1)], 2026)
  assert.equal(b.used, 11)
  assert.equal(b.remaining, 5)
  assert.equal(b.available, 5)
})

test('leave in other years does not reduce this year (old bug)', () => {
  const balances = [bal(2026, 'MC', 14), bal(2027, 'MC', 14)]
  const leaves = [leave('MC', '2026-05-01', '2026-05-03')]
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
  const leaves = [leave('AL', '2026-02-01', '2026-02-10'), leave('AL', '2027-03-01', '2027-03-03')]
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
  const leaves = [leave('MC', '2026-05-01', '2026-05-03', 'Pending'), leave('MC', '2026-06-01', '2026-06-03', 'Rejected')]
  assert.equal(getBalance(leaves, S, 'MC', balances, 2026).remaining, 14)
})

test('checkLeaveFits checks each year separately', () => {
  const balances = [bal(2026, 'AL', 8, 7), bal(2027, 'AL', 8)] // 1 day left in 2026
  assert.equal(checkLeaveFits([], balances, S, 'AL', '2026-12-31', '2027-01-02'), '') // 1 in 2026 + 2 in 2027
  assert.match(checkLeaveFits([], balances, S, 'AL', '2026-12-30', '2027-01-02'), /2 AL days in 2026, but only 1/)
  assert.match(checkLeaveFits([], [bal(2026, 'AL', 8)], S, 'AL', '2026-12-31', '2027-01-01'), /2027 balance has not been set up/)
  assert.equal(checkLeaveFits([], [], S, 'UPL', '2026-01-01', '2026-01-05'), '')
})

test('missing balance row reports missing with zero limit', () => {
  const b = getBalance([], S, 'MC', [], 2026)
  assert.equal(b.missing, true)
  assert.equal(b.remaining, 0)
})
