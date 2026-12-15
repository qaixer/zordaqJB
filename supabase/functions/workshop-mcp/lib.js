// Helper tulen (tiada Supabase / Deno API) untuk workshop-mcp, supaya boleh diuji dengan `node --test`.

export const JOB_STATUSES = ['Baru', 'Diagnos', 'Tunggu Parts', 'Sedang Repair', 'Siap', 'Collected']
export const APPOINTMENT_STATUSES = ['Pending Review', 'Confirmed', 'Completed', 'Cancelled']
export const STAFF_LEAVE_TYPES = ['MC', 'AL']
export const SUPPORTED_PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
export const LATEST_PROTOCOL_VERSION = SUPPORTED_PROTOCOL_VERSIONS[0]

/** Sama dengan public.normalize_plate_no / src/lib/jobCards.js: huruf besar, buang ruang & simbol. */
export function normalizePlateNo(value = '') {
  return String(value).toUpperCase().replace(/[^A-Z0-9]/g, '')
}

/** Pilih versi protokol: guna versi client jika disokong, jika tidak versi terbaru kita. */
export function negotiateProtocolVersion(requested) {
  return SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_PROTOCOL_VERSION
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const ISO_TIME = /^([01]\d|2[0-3]):[0-5]\d$/

export function isIsoDate(value) {
  if (typeof value !== 'string' || !ISO_DATE.test(value)) return false
  const d = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value
}

export function isTime(value) {
  return typeof value === 'string' && ISO_TIME.test(value)
}

/** Tambah n hari pada 'YYYY-MM-DD'. */
export function addDays(date, n) {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** Julat masa UTC untuk satu tarikh waktu Malaysia (UTC+8, tiada DST). */
export function mytDayRangeUtc(date) {
  const start = new Date(`${date}T00:00:00+08:00`).toISOString()
  const end = new Date(`${addDays(date, 1)}T00:00:00+08:00`).toISOString()
  return { start, end }
}

export class ToolInputError extends Error {}

export function requireString(args, key, { max = 2000, optional = false } = {}) {
  const value = args?.[key]
  if (value === undefined || value === null || value === '') {
    if (optional) return undefined
    throw new ToolInputError(`"${key}" is required.`)
  }
  if (typeof value !== 'string') throw new ToolInputError(`"${key}" must be text.`)
  const trimmed = value.trim()
  if (!optional && !trimmed) throw new ToolInputError(`"${key}" is required.`)
  if (trimmed.length > max) throw new ToolInputError(`"${key}" is too long (max ${max} characters).`)
  return trimmed
}

export function requireEnum(args, key, allowed, { optional = false } = {}) {
  const value = args?.[key]
  if (value === undefined || value === null || value === '') {
    if (optional) return undefined
    throw new ToolInputError(`"${key}" is required. Allowed: ${allowed.join(', ')}.`)
  }
  if (!allowed.includes(value)) throw new ToolInputError(`"${key}" must be one of: ${allowed.join(', ')}.`)
  return value
}

export function requireDate(args, key, { optional = false } = {}) {
  const value = args?.[key]
  if (value === undefined || value === null || value === '') {
    if (optional) return undefined
    throw new ToolInputError(`"${key}" is required (YYYY-MM-DD).`)
  }
  if (!isIsoDate(value)) throw new ToolInputError(`"${key}" must be a valid date in YYYY-MM-DD format.`)
  return value
}

export function optionalInt(args, key, { min, max, fallback }) {
  const value = args?.[key]
  if (value === undefined || value === null || value === '') return fallback
  const n = Number(value)
  if (!Number.isInteger(n) || n < min || n > max) throw new ToolInputError(`"${key}" must be a whole number from ${min} to ${max}.`)
  return n
}

/** Escape % _ \ untuk ilike PostgREST, dan buang aksara yang merosakkan sintaks .or(). */
export function ilikePattern(text) {
  const cleaned = String(text).replace(/[,()*]/g, ' ').replace(/[\\%_]/g, (c) => `\\${c}`).trim()
  return `%${cleaned}%`
}

/** Balasan JSON-RPC. */
export function rpcResult(id, result) {
  return { jsonrpc: '2.0', id, result }
}

export function rpcError(id, code, message, data) {
  return { jsonrpc: '2.0', id: id ?? null, error: data === undefined ? { code, message } : { code, message, data } }
}

/** Hasil tool MCP: teks JSON yang kemas + structuredContent. */
export function toolResult(data, { isError = false } = {}) {
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2)
  const result = { content: [{ type: 'text', text }], isError }
  if (!isError && data && typeof data === 'object' && !Array.isArray(data)) result.structuredContent = data
  return result
}

/** Ambil token dari header Authorization: Bearer <token>. */
export function bearerToken(header) {
  const match = /^Bearer\s+(.+)$/i.exec(header || '')
  return match ? match[1].trim() : ''
}
