// Notifikasi dalaman admin -> staff. Logik tulen (tiada Supabase), ada test.
// Table: staff_notifications + staff_notification_recipients (migration 20261217090000).

export const HEADER_MAX = 120
export const CONTENT_MAX = 2000

// Kelas Tailwind ditulis penuh supaya tidak dibuang semasa build.
export const NOTIFICATION_MODES = {
  alert: {
    label: 'Alert',
    colour: 'Red',
    description: 'Important matter or warning, needs immediate attention',
    header: 'bg-red-500 text-white',
    body: 'border-red-400/40 bg-red-500/15',
    chip: 'bg-red-500',
    ring: 'border-red-400 bg-red-500/20 text-red-100',
  },
  announcement: {
    label: 'Announcement',
    colour: 'Green',
    description: 'General information',
    header: 'bg-green-500 text-white',
    body: 'border-green-400/40 bg-green-500/15',
    chip: 'bg-green-500',
    ring: 'border-green-400 bg-green-500/20 text-green-100',
  },
  instructions: {
    label: 'Instructions',
    colour: 'Yellow',
    description: 'Work instructions that must be followed',
    header: 'bg-yellow-400 text-ink',
    body: 'border-yellow-300/40 bg-yellow-400/15',
    chip: 'bg-yellow-400',
    ring: 'border-yellow-300 bg-yellow-400/20 text-yellow-100',
  },
}

export const MODE_ORDER = ['alert', 'announcement', 'instructions']

export function modeInfo(mode) {
  return NOTIFICATION_MODES[mode] || NOTIFICATION_MODES.announcement
}

// Status satu penerima untuk paparan admin.
// Faham menang walaupun staff kemudian tekan X.
export function recipientStatus(row) {
  if (!row) return 'unread'
  if (row.deleted_at) return 'deleted'
  if (row.acknowledged_at) return 'acknowledged'
  if (row.dismissed_at) return 'hidden'
  return 'unread'
}

export const STATUS_LABELS = {
  unread: 'Not read',
  hidden: 'Hidden without Faham',
  acknowledged: 'Faham',
  deleted: 'Deleted',
}

function byNewest(field) {
  return (a, b) => String(b[field] || '').localeCompare(String(a[field] || ''))
}

// rows: baris staff_notification_recipients milik user, dengan embed staff_notifications.
// Pulangkan { active, inbox, unacknowledged }: active = belum di-X (main page),
// inbox = dah di-X, unacknowledged = bilangan belum Faham (aktif + inbox) untuk ikon bell.
export function splitMyNotifications(rows) {
  const items = (rows || [])
    .filter((row) => row && !row.deleted_at && row.staff_notifications)
    .map((row) => ({
      ...row.staff_notifications,
      id: row.notification_id || row.staff_notifications.id,
      acknowledged_at: row.acknowledged_at || null,
      dismissed_at: row.dismissed_at || null,
    }))
  const active = items.filter((item) => !item.dismissed_at).sort(byNewest('created_at'))
  const inbox = items.filter((item) => item.dismissed_at).sort(byNewest('created_at'))
  const unacknowledged = items.filter((item) => !item.acknowledged_at).length
  return { active, inbox, unacknowledged }
}

// Kemas kini setempat selepas RPC berjaya (tanpa muat semula semua).
export function markMyNotification(rows, notificationId, field, at) {
  return (rows || []).map((row) => row.notification_id === notificationId && !row[field] ? { ...row, [field]: at } : row)
}

export function validateNotificationDraft(draft) {
  const header = String(draft?.header || '').trim()
  const content = String(draft?.content || '').trim()
  if (!header) return 'Header is required.'
  if (header.length > HEADER_MAX) return `Header must be ${HEADER_MAX} characters or less.`
  if (!content) return 'Content is required.'
  if (content.length > CONTENT_MAX) return `Content must be ${CONTENT_MAX} characters or less.`
  if (!NOTIFICATION_MODES[draft?.mode]) return 'Choose a mode.'
  if (!draft?.allStaff && !(draft?.staffIds || []).length) return 'Choose at least one recipient.'
  return ''
}

// Penerima yang boleh dipilih: profile aktif sahaja (staff dan admin).
export function recipientCandidates(profiles) {
  return (profiles || [])
    .filter((person) => person?.is_active)
    .sort((a, b) => String(a.nickname || a.full_name || '').localeCompare(String(b.nickname || b.full_name || ''), 'en', { sensitivity: 'base' }))
}

// Siapa yang akan terima jika dihantar (sama dengan logik RPC send_staff_notification).
export function resolveRecipientIds(profiles, { allStaff = false, staffIds = [] } = {}) {
  const chosen = new Set(staffIds || [])
  return recipientCandidates(profiles)
    .filter((person) => (allStaff && person.role === 'staff') || chosen.has(person.id))
    .map((person) => person.id)
}

export function summarizeRecipients(recipients) {
  const counts = { unread: 0, hidden: 0, acknowledged: 0, deleted: 0, total: 0 }
  for (const row of recipients || []) {
    counts[recipientStatus(row)] += 1
    counts.total += 1
  }
  return counts
}
