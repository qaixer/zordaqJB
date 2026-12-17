import { test } from 'node:test'
import assert from 'node:assert/strict'
import { awolStreaks, isWorkingDay, listIsOpen, noRecordList, parseWorkEnd } from './absence.js'

const users = [
  { id: 'a', role: 'admin', is_active: true },
  { id: 's1', role: 'staff', is_active: true },
  { id: 's2', role: 'staff', is_active: true },
  { id: 'off', role: 'staff', is_active: false },
]
const employment = {
  s1: { date_joined: '2026-01-01', date_left: null },
  s2: { date_joined: '2026-01-01', date_left: null },
  off: { date_joined: '2026-01-01', date_left: null },
}
// Khamis 17 Dis 2026
const D = '2026-12-17'
const ids = (list) => list.map((row) => row.person.id)

test('staff tanpa clock-in dan tanpa cuti masuk senarai; admin dan staff tak aktif tidak', () => {
  assert.deepEqual(ids(noRecordList({ users, date: D, employment })), ['s1', 's2'])
})

test('clock-in ikut tarikh Malaysia (bukan UTC)', () => {
  const attendance = [
    { staff_id: 's1', type: 'in', timestamp: '2026-12-17T00:30:00Z' }, // 08:30 MYT 17hb
    { staff_id: 's2', type: 'in', timestamp: '2026-12-17T16:30:00Z' }, // 00:30 MYT 18hb
  ]
  assert.deepEqual(ids(noRecordList({ users, date: D, employment, attendance })), ['s2'])
  // clock-out sahaja tidak dikira hadir
  assert.deepEqual(ids(noRecordList({ users, date: D, employment, attendance: [{ staff_id: 's1', type: 'out', timestamp: '2026-12-17T10:00:00Z' }] })), ['s1', 's2'])
})

test('hari Ahad dan cuti umum verified: senarai kosong', () => {
  assert.equal(isWorkingDay('2026-12-20'), false) // Ahad
  assert.deepEqual(noRecordList({ users, date: '2026-12-20', employment }), [])
  assert.deepEqual(noRecordList({ users, date: '2026-12-25', employment, holidays: new Set(['2026-12-25']) }), [])
  assert.equal(noRecordList({ users, date: '2026-12-26', employment }).length, 2) // Sabtu = hari kerja
})

test('cuti Approved dikecualikan; cuti Pending kekal dengan pendingLeave', () => {
  const leaves = [
    { id: 'l1', staff_id: 's1', type: 'AL', status: 'Approved', start_date: '2026-12-16', end_date: '2026-12-18' },
    { id: 'l2', staff_id: 's2', type: 'MC', status: 'Pending', start_date: D, end_date: D },
  ]
  const list = noRecordList({ users, date: D, employment, leaves })
  assert.deepEqual(ids(list), ['s2'])
  assert.equal(list[0].pendingLeave.id, 'l2')
  // Rejected tidak dikira
  const rejected = noRecordList({ users, date: D, employment, leaves: [{ staff_id: 's1', status: 'Rejected', start_date: D, end_date: D }] })
  assert.deepEqual(ids(rejected), ['s1', 's2'])
  assert.equal(rejected[0].pendingLeave, null)
})

test('staff belum mula, dah berhenti, atau tarikh mula kosong: tidak masuk', () => {
  const emp = {
    s1: { date_joined: '2026-12-18', date_left: null }, // belum mula
    s2: { date_joined: '2026-01-01', date_left: '2026-12-16' }, // dah berhenti
  }
  assert.deepEqual(noRecordList({ users, date: D, employment: emp }), [])
  // date_left = hari kerja terakhir (inklusif)
  assert.deepEqual(ids(noRecordList({ users, date: D, employment: { s2: { date_joined: D, date_left: D } } })), ['s2'])
  assert.deepEqual(noRecordList({ users, date: D, employment: {} }), [])
})

test('staff yang dah ada rekod ABSENT (apa-apa status) tidak masuk senarai lagi', () => {
  const absences = [{ staff_id: 's1', absence_date: D, status: 'present' }]
  assert.deepEqual(ids(noRecordList({ users, date: D, employment, absences })), ['s2'])
})

test('senarai dibuka selepas waktu tamat kerja hari ini, atau untuk tarikh lepas', () => {
  assert.equal(listIsOpen(D, D, '17:59', '18:00'), false)
  assert.equal(listIsOpen(D, D, '18:00', '18:00'), true)
  assert.equal(listIsOpen('2026-12-16', D, '09:00', '18:00'), true)
  assert.equal(listIsOpen('2026-12-18', D, '23:00', '18:00'), false)
})

test('parseWorkEnd baca kolum time dan fallback 18:00', () => {
  assert.equal(parseWorkEnd('18:00:00'), '18:00')
  assert.equal(parseWorkEnd('9:30:00'), '09:30')
  assert.equal(parseWorkEnd(null), '18:00')
  assert.equal(parseWorkEnd('25:00'), '18:00')
})

test('amaran AWOL: > 2 hari bekerja berturut-turut, Ahad dan cuti umum tidak memutuskan', () => {
  const row = (staff_id, absence_date, status = 'absent') => ({ staff_id, absence_date, status })
  // Jumaat 18, Sabtu 19, (Ahad 20), Isnin 21 = 3 hari kerja berturut-turut
  assert.deepEqual(awolStreaks([row('s1', '2026-12-18'), row('s1', '2026-12-19'), row('s1', '2026-12-21')]),
    [{ staffId: 's1', start: '2026-12-18', end: '2026-12-21', days: 3 }])
  // 2 hari sahaja: tiada amaran
  assert.deepEqual(awolStreaks([row('s1', '2026-12-18'), row('s1', '2026-12-19')]), [])
  // Selasa 22 hadir (tiada rekod) memutuskan rentetan
  assert.deepEqual(awolStreaks([row('s1', '2026-12-19'), row('s1', '2026-12-21'), row('s1', '2026-12-23')]), [])
  // cuti umum Jumaat 25 dilangkau: Khamis 24, Sabtu 26, Isnin 28
  assert.equal(awolStreaks([row('s1', '2026-12-24'), row('s1', '2026-12-26'), row('s1', '2026-12-28')], new Set(['2026-12-25']))[0].days, 3)
  // ABSENT yang dah ditukar (leave/present) tidak dikira
  assert.deepEqual(awolStreaks([row('s1', '2026-12-17'), row('s1', '2026-12-18', 'leave'), row('s1', '2026-12-19')]), [])
})
