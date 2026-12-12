import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { setPublicHolidays } from './leave.js'
import { approvedDaysByType, approvedLeavesInYear, clockInDateSet, leaveDayMap, monthGrid, monthSummary, serviceLength, shiftMonth, staffLeaveYears } from './leaveCalendar.js'

const S = 'staff-1'
const leave = (id, type, start_date, end_date, status = 'Approved', staff_id = S) => ({ id, staff_id, type, start_date, end_date, status })

afterEach(() => setPublicHolidays([]))

test('shiftMonth crosses years', () => {
  assert.equal(shiftMonth('2026-12', 1), '2027-01')
  assert.equal(shiftMonth('2026-01', -1), '2025-12')
  assert.equal(shiftMonth('2026-05', 0), '2026-05')
})

test('monthGrid starts Monday, ends Sunday, covers the whole month', () => {
  const weeks = monthGrid('2026-12') // 1 Dec 2026 is a Tuesday
  assert.equal(weeks[0][0].date, '2026-11-30')
  assert.equal(weeks[0][0].inMonth, false)
  assert.equal(weeks[0][1].date, '2026-12-01')
  for (const week of weeks) { assert.equal(week.length, 7); assert.equal(week[0].weekday, 1); assert.equal(week[6].weekday, 0) }
  const inMonth = weeks.flat().filter((d) => d.inMonth).map((d) => d.date)
  assert.equal(inMonth.length, 31)
  assert.equal(inMonth.at(-1), '2026-12-31')
  // February 2027 starts on Monday: no leading days from January
  assert.equal(monthGrid('2027-02')[0][0].date, '2027-02-01')
})

test('leaveDayMap shows Approved and Pending only, clipped to range', () => {
  const leaves = [
    leave('a', 'AL', '2026-11-29', '2026-12-02'),
    leave('p', 'MC', '2026-12-02', '2026-12-02', 'Pending'),
    leave('r', 'MC', '2026-12-03', '2026-12-03', 'Rejected'),
    leave('o', 'UPL', '2026-12-02', '2026-12-02', 'Approved', 'other'),
  ]
  const map = leaveDayMap(leaves, S, '2026-12-01', '2026-12-31')
  assert.deepEqual(Object.keys(map).sort(), ['2026-12-01', '2026-12-02'])
  assert.deepEqual(map['2026-12-02'].map((item) => item.id), ['a', 'p']) // Approved first
  assert.equal(map['2026-12-03'], undefined)
})

test('approved leave list and totals use days inside the year', () => {
  setPublicHolidays(['2026-12-25'])
  const leaves = [
    leave('x', 'AL', '2026-12-30', '2027-01-02'), // Wed-Sat: 2 days in 2026, 2 in 2027
    leave('y', 'MC', '2026-12-24', '2026-12-27'), // Thu, Fri(holiday), Sat, Sun -> 2
    leave('z', 'UPL', '2026-03-01', '2026-03-03'), // calendar days -> 3
    leave('p', 'AL', '2026-06-01', '2026-06-01', 'Pending'),
  ]
  const list = approvedLeavesInYear(leaves, S, 2026)
  assert.deepEqual(list.map((item) => [item.id, item.daysInYear]), [['x', 2], ['y', 2], ['z', 3]])
  assert.deepEqual(approvedDaysByType(leaves, S, 2026), { MC: 2, AL: 2, UPL: 3 })
  assert.deepEqual(approvedDaysByType(leaves, S, 2027), { MC: 0, AL: 2, UPL: 0 })
})

test('staffLeaveYears merges balances and leave years', () => {
  const years = staffLeaveYears([leave('x', 'AL', '2024-12-30', '2025-01-02')], [{ staff_id: S, year: 2023, type: 'AL' }, { staff_id: 'other', year: 2020, type: 'AL' }], S, 2026)
  assert.deepEqual(years, [2026, 2025, 2024, 2023])
})

test('serviceLength', () => {
  assert.equal(serviceLength('', null, '2026-12-12'), '')
  assert.equal(serviceLength('2024-09-15', null, '2026-12-12'), '2 yrs 2 mths')
  assert.equal(serviceLength('2026-12-01', null, '2026-12-12'), '0 mths')
  assert.equal(serviceLength('2025-12-12', null, '2026-12-12'), '1 yr')
  assert.equal(serviceLength('2024-01-01', '2025-06-30', '2026-12-12'), '1 yr 5 mths')
  assert.equal(serviceLength('2027-01-01', null, '2026-12-12'), '')
})

test('monthSummary: working days, leave, attendance reconcile', () => {
  setPublicHolidays(['2026-12-25'])
  // Dec 2026: 31 days, 4 Sundays (6, 13, 20, 27), 25 Dec holiday -> 26 working days
  const leaves = [
    leave('a', 'AL', '2026-12-05', '2026-12-07'), // Sat, Sun, Mon -> AL 2
    leave('m', 'MC', '2026-12-09', '2026-12-09'),
    leave('u', 'UPL', '2026-12-26', '2026-12-27'), // Sat (working) + Sun (off day)
    leave('p', 'AL', '2026-12-30', '2026-12-31', 'Pending'),
    leave('r', 'MC', '2026-12-10', '2026-12-10', 'Rejected'),
  ]
  const clockIns = new Set(['2026-12-01', '2026-12-02', '2026-12-06', '2026-12-09', '2026-12-25'])
  const s = monthSummary({ leaves, staffId: S, month: '2026-12', clockInDates: clockIns, today: '2026-12-04' })
  assert.equal(s.workingDays, 26)
  assert.deepEqual(s.leave, { MC: 1, AL: 2, UPL: 1 })
  assert.equal(s.totalLeave, 4)
  assert.equal(s.uplOffDays, 1)
  assert.deepEqual(s.pending, { MC: 0, AL: 2, UPL: 0 })
  assert.equal(s.expectedWork, 22)
  assert.equal(s.workingDays - s.totalLeave, s.expectedWork)
  assert.equal(s.present, 2)
  assert.equal(s.presentOnLeave, 1) // 9 Dec MC
  assert.equal(s.offDayWork, 2) // Sun 6 + holiday 25
  assert.equal(s.absent, 1) // 3 Dec (4 Dec is today, not counted yet)
})

test('monthSummary ignores days outside date joined / date left', () => {
  const leaves = [leave('a', 'AL', '2026-12-21', '2026-12-22')]
  const s = monthSummary({ leaves, staffId: S, month: '2026-12', clockInDates: new Set(['2026-12-13', '2026-12-20']), today: '2026-12-31', joined: '2026-12-14', left: '2026-12-19' })
  assert.equal(s.workingDays, 6) // Mon 14 - Sat 19
  assert.equal(s.totalLeave, 0)
  assert.equal(s.offDayWork, 0)
  assert.equal(s.absent, 6)
})

test('clockInDateSet uses Malaysia date and clock-ins only', () => {
  const rows = [
    { staff_id: S, type: 'in', timestamp: '2026-12-01T16:30:00Z' }, // 2 Dec 00:30 MYT
    { staff_id: S, type: 'out', timestamp: '2026-12-03T10:00:00Z' },
    { staff_id: 'other', type: 'in', timestamp: '2026-12-04T01:00:00Z' },
  ]
  assert.deepEqual([...clockInDateSet(rows, S)], ['2026-12-02'])
})
