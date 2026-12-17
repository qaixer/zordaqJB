import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  CONTENT_MAX, HEADER_MAX, markMyNotification, modeInfo, recipientCandidates, recipientStatus, resolveRecipientIds,
  splitMyNotifications, summarizeRecipients, validateNotificationDraft,
} from './notifications.js'

const note = (id, created_at, mode = 'alert') => ({ id, header: `H${id}`, content: `C${id}`, mode, created_at })

test('status: Faham wins over X, deleted wins over all', () => {
  assert.equal(recipientStatus({}), 'unread')
  assert.equal(recipientStatus({ dismissed_at: '2026-12-17T01:00:00Z' }), 'hidden')
  assert.equal(recipientStatus({ acknowledged_at: '2026-12-17T01:00:00Z' }), 'acknowledged')
  assert.equal(recipientStatus({ acknowledged_at: 'a', dismissed_at: 'b' }), 'acknowledged')
  assert.equal(recipientStatus({ acknowledged_at: 'a', deleted_at: 'c' }), 'deleted')
  assert.equal(recipientStatus(null), 'unread')
})

test('split: active = not dismissed, inbox = dismissed, count = not acknowledged', () => {
  const rows = [
    { notification_id: '1', staff_notifications: note('1', '2026-12-15T00:00:00Z') },
    { notification_id: '2', acknowledged_at: 'x', staff_notifications: note('2', '2026-12-16T00:00:00Z') },
    { notification_id: '3', dismissed_at: 'y', staff_notifications: note('3', '2026-12-14T00:00:00Z') },
    { notification_id: '4', dismissed_at: 'y', acknowledged_at: 'x', staff_notifications: note('4', '2026-12-13T00:00:00Z') },
    { notification_id: '5', deleted_at: 'z', staff_notifications: note('5', '2026-12-17T00:00:00Z') },
    { notification_id: '6', staff_notifications: null },
  ]
  const { active, inbox, unacknowledged } = splitMyNotifications(rows)
  assert.deepEqual(active.map((item) => item.id), ['2', '1'])
  assert.deepEqual(inbox.map((item) => item.id), ['3', '4'])
  assert.equal(unacknowledged, 2)
  assert.equal(active[0].acknowledged_at, 'x')
  assert.deepEqual(splitMyNotifications(undefined), { active: [], inbox: [], unacknowledged: 0 })
})

test('local mark sets a field once and never overwrites', () => {
  const rows = [{ notification_id: '1' }, { notification_id: '2', acknowledged_at: 'old' }]
  const once = markMyNotification(rows, '1', 'acknowledged_at', 'new')
  assert.equal(once[0].acknowledged_at, 'new')
  assert.equal(markMyNotification(rows, '2', 'acknowledged_at', 'new')[1].acknowledged_at, 'old')
  assert.equal(rows[0].acknowledged_at, undefined)
})

test('draft validation', () => {
  const ok = { header: ' Hi ', content: 'Body', mode: 'announcement', allStaff: true, staffIds: [] }
  assert.equal(validateNotificationDraft(ok), '')
  assert.match(validateNotificationDraft({ ...ok, header: '  ' }), /Header/)
  assert.match(validateNotificationDraft({ ...ok, header: 'x'.repeat(HEADER_MAX + 1) }), /Header/)
  assert.equal(validateNotificationDraft({ ...ok, header: 'x'.repeat(HEADER_MAX) }), '')
  assert.match(validateNotificationDraft({ ...ok, content: '' }), /Content/)
  assert.match(validateNotificationDraft({ ...ok, content: 'x'.repeat(CONTENT_MAX + 1) }), /Content/)
  assert.match(validateNotificationDraft({ ...ok, mode: 'other' }), /mode/)
  assert.match(validateNotificationDraft({ ...ok, allStaff: false }), /recipient/)
  assert.equal(validateNotificationDraft({ ...ok, allStaff: false, staffIds: ['a'] }), '')
})

test('recipients: active only; all staff excludes admin unless picked', () => {
  const profiles = [
    { id: 'b', nickname: 'Bob', role: 'staff', is_active: true },
    { id: 'a', nickname: 'Ali', role: 'staff', is_active: true },
    { id: 'p', nickname: 'Paan', role: 'admin', is_active: true },
    { id: 'x', nickname: 'Gone', role: 'staff', is_active: false },
  ]
  assert.deepEqual(recipientCandidates(profiles).map((p) => p.id), ['a', 'b', 'p'])
  assert.deepEqual(resolveRecipientIds(profiles, { allStaff: true }), ['a', 'b'])
  assert.deepEqual(resolveRecipientIds(profiles, { allStaff: true, staffIds: ['p'] }), ['a', 'b', 'p'])
  assert.deepEqual(resolveRecipientIds(profiles, { staffIds: ['x', 'b'] }), ['b'])
})

test('summary counts and mode fallback', () => {
  const counts = summarizeRecipients([{}, { dismissed_at: 'a' }, { acknowledged_at: 'b' }, { deleted_at: 'c' }, {}])
  assert.deepEqual(counts, { unread: 2, hidden: 1, acknowledged: 1, deleted: 1, total: 5 })
  assert.equal(modeInfo('alert').label, 'Alert')
  assert.equal(modeInfo('nope').label, 'Announcement')
})
