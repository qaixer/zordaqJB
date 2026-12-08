import { stripModelFromVariant } from './carModels.js'

// Jadual servis ikut mileage (data ProCare Proton). Table service_schedule_items simpan
// item yang patut ditukar pada setiap checkpoint (contoh 10,000 km / 6 bulan) untuk satu car_model.
// Tiada harga: ini cadangan item untuk staff beritahu customer sahaja.

// Baris dalam data ProCare yang bukan parts/item servis.
const NON_ITEM = /^(service labou?r|service tax|grand total|sst\b|labou?r\b)/i

export function isServiceItem(name) {
  const text = String(name || '').trim()
  return Boolean(text) && !NON_ITEM.test(text)
}

// Parser CSV ringkas (sokong "petikan", koma dan baris baru dalam petikan, BOM).
export function parseCsv(text) {
  const input = String(text || '').replace(/^﻿/, '')
  const rows = []
  let row = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]
    if (quoted) {
      if (ch === '"' && input[i + 1] === '"') { cell += '"'; i += 1 }
      else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(cell); cell = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && input[i + 1] === '\n') i += 1
      row.push(cell); rows.push(row); row = []; cell = ''
    } else cell += ch
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row) }
  return rows.filter((r) => r.some((value) => String(value).trim() !== ''))
}

export function parseNumber(value) {
  const digits = String(value ?? '').replace(/[^\d]/g, '')
  return digits ? Number(digits) : null
}

function findColumn(headers, ...names) {
  const lower = headers.map((h) => String(h || '').trim().toLowerCase())
  for (const name of names) {
    const index = lower.findIndex((h) => h === name || h.startsWith(`${name} `) || h.startsWith(`${name}(`))
    if (index >= 0) return index
  }
  return -1
}

// CSV dari tab "ProCare Data": Model, Variant, Mileage (km), Tempoh (bulan), Servis, No., Item, Harga (RM).
// Harga diabaikan. Baris labour/tax/total dibuang. Item berulang dalam checkpoint yang sama dibuang.
export function parseScheduleCsv(text) {
  const rows = parseCsv(text)
  if (!rows.length) return { error: 'File kosong.', entries: [], skipped: 0 }
  const headers = rows[0]
  const col = {
    model: findColumn(headers, 'model'),
    variant: findColumn(headers, 'variant'),
    mileage: findColumn(headers, 'mileage', 'mileage (km)'),
    months: findColumn(headers, 'tempoh', 'months', 'tempoh (bulan)'),
    item: findColumn(headers, 'item', 'parts description'),
  }
  const missing = ['model', 'mileage', 'item'].filter((key) => col[key] < 0)
  if (missing.length) return { error: `Kolum tiada dalam CSV: ${missing.join(', ')}`, entries: [], skipped: 0 }

  const seen = new Set()
  const entries = []
  let skipped = 0
  for (const row of rows.slice(1)) {
    const model = String(row[col.model] || '').trim()
    const variant = col.variant >= 0 ? String(row[col.variant] || '').trim() : ''
    const mileage = parseNumber(row[col.mileage])
    const months = col.months >= 0 ? parseNumber(row[col.months]) : null
    const item = String(row[col.item] || '').trim().replace(/\s+/g, ' ')
    if (!model || !mileage || !isServiceItem(item)) { skipped += 1; continue }
    const key = [model, variant, mileage, item].map((v) => String(v).toLowerCase()).join('|')
    if (seen.has(key)) { skipped += 1; continue }
    seen.add(key)
    const order = entries.filter((e) => e.model === model && e.variant === variant && e.mileage_km === mileage).length + 1
    entries.push({ model, variant, mileage_km: mileage, months, item, sort_order: order })
  }
  return { entries, skipped }
}

// Padankan model/variant CSV dengan car_models (brand dipilih admin).
// Variant dalam car_models mungkin dah dikemas ("ERTIGA AT" -> "AT"), jadi banding kedua-dua bentuk.
export function matchCarModel(carModels = [], brand, model, variant) {
  const norm = (v) => String(v || '').trim().toLowerCase().replace(/\s+/g, ' ')
  const b = norm(brand)
  const m = norm(model)
  const v = norm(stripModelFromVariant(model, variant))
  return carModels.find((cm) => norm(cm.brand) === b && norm(cm.model) === m && norm(stripModelFromVariant(cm.model, cm.variant)) === v) || null
}

// Kumpul entri ikut model/variant dan padankan dengan car_models.
export function groupForImport(entries, carModels, brand) {
  const groups = new Map()
  for (const entry of entries) {
    const key = `${entry.model}|${entry.variant}`
    if (!groups.has(key)) groups.set(key, { model: entry.model, variant: entry.variant, carModel: matchCarModel(carModels, brand, entry.model, entry.variant), rows: [] })
    groups.get(key).rows.push(entry)
  }
  return [...groups.values()]
}

// Susun baris jadual satu model jadi senarai checkpoint: [{ mileage_km, months, items: [..] }].
export function buildCheckpoints(rows = []) {
  const map = new Map()
  for (const row of rows) {
    const km = Number(row.mileage_km)
    if (!km) continue
    if (!map.has(km)) map.set(km, { mileage_km: km, months: row.months ?? null, items: [] })
    const cp = map.get(km)
    if (cp.months == null && row.months != null) cp.months = row.months
    cp.items.push({ item: row.item, sort_order: row.sort_order ?? 0 })
  }
  return [...map.values()]
    .sort((a, b) => a.mileage_km - b.mileage_km)
    .map((cp) => ({ ...cp, items: cp.items.sort((a, b) => a.sort_order - b.sort_order).map((i) => i.item) }))
}

function nearest(checkpoints, km) {
  let best = checkpoints[0]
  for (const cp of checkpoints) {
    const diff = Math.abs(cp.mileage_km - km)
    const bestDiff = Math.abs(best.mileage_km - km)
    // Sama jarak (contoh 85,000 antara 80k & 90k) -> ambil checkpoint lebih tinggi.
    if (diff < bestDiff || (diff === bestDiff && cp.mileage_km > best.mileage_km)) best = cp
  }
  return best
}

// Cadangan servis untuk mileage semasa: checkpoint terdekat + checkpoint seterusnya.
// Lebih dari checkpoint terakhir (contoh 200k): kitaran diulang dari awal (tanpa servis pertama
// 1,000 km) dan ditanda `estimated` kerana jadual Proton tak liputi mileage itu.
export function serviceSuggestion(checkpoints = [], mileageKm) {
  const km = Number(mileageKm)
  if (!checkpoints.length || !Number.isFinite(km) || km <= 0) return null
  const max = checkpoints[checkpoints.length - 1].mileage_km
  const lastGap = max - (checkpoints[checkpoints.length - 2]?.mileage_km ?? max)
  if (km <= max + lastGap / 2) {
    const current = nearest(checkpoints, km)
    const index = checkpoints.indexOf(current)
    return { current, next: checkpoints[index + 1] || null, estimated: false, cycleOffset: 0 }
  }
  const cycle = checkpoints.filter((cp) => cp.mileage_km >= 10000)
  if (!cycle.length) return null
  const cycleMax = cycle[cycle.length - 1].mileage_km
  const offset = Math.floor((km - 1) / cycleMax) * cycleMax
  const base = nearest(cycle, km - offset)
  const index = cycle.indexOf(base)
  const shift = (cp, add) => ({ ...cp, mileage_km: cp.mileage_km + add, months: null })
  const current = shift(base, offset)
  const nextBase = cycle[index + 1]
  const next = nextBase ? shift(nextBase, offset) : shift(cycle[0], offset + cycleMax)
  return { current, next, estimated: true, cycleOffset: offset }
}

export function formatKm(km) {
  return `${new Intl.NumberFormat('en-MY').format(Number(km) || 0)} km`
}

export function checkpointLabel(cp) {
  if (!cp) return ''
  return cp.months ? `${formatKm(cp.mileage_km)} / ${cp.months} months` : formatKm(cp.mileage_km)
}

// Nilai input mileage -> integer atau null.
export function cleanMileage(value) {
  const n = parseNumber(value)
  return n == null ? null : Math.min(n, 2000000)
}

// Senarai nama model (unik, ikut abjad/nombor) untuk satu brand — dropdown "Model" dalam editor.
export function modelOptions(carModels = [], brand) {
  const b = String(brand || '').trim().toLowerCase()
  const names = carModels.filter((m) => String(m.brand || '').trim().toLowerCase() === b).map((m) => String(m.model || '').trim()).filter(Boolean)
  return [...new Set(names)].sort((x, y) => x.localeCompare(y, 'en', { numeric: true, sensitivity: 'base' }))
}

// Variant untuk model terpilih (rekod car_models), ikut sort_order kemudian nama.
export function variantOptions(carModels = [], brand, model) {
  const b = String(brand || '').trim().toLowerCase()
  const m = String(model || '').trim().toLowerCase()
  return carModels
    .filter((cm) => String(cm.brand || '').trim().toLowerCase() === b && String(cm.model || '').trim().toLowerCase() === m)
    .sort((x, y) => (x.sort_order ?? 0) - (y.sort_order ?? 0) || String(x.variant || '').localeCompare(String(y.variant || ''), 'en', { numeric: true }))
}

// Cadangan tempoh bulan untuk mileage baru ikut corak ProCare (10,000 km = 6 bulan, 1,000 km = 1 bulan).
export function defaultMonths(km) {
  const n = Number(km)
  if (!n || n <= 0) return null
  if (n <= 1000) return 1
  return Math.max(1, Math.round((n / 10000) * 6))
}

// Tukar kedudukan item (atas/bawah) -> senarai { id, sort_order } yang perlu dikemas kini.
export function moveItem(items = [], index, direction) {
  const target = index + direction
  if (index < 0 || target < 0 || index >= items.length || target >= items.length) return []
  const order = items.map((item) => item.id)
  ;[order[index], order[target]] = [order[target], order[index]]
  return order.map((id, i) => ({ id, sort_order: i + 1 })).filter((row) => items.find((item) => item.id === row.id)?.sort_order !== row.sort_order)
}
