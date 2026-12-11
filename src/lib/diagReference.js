import { carModelKey, stripModelFromVariant } from './carModels.js'
import { parseCsv } from './serviceSchedule.js'

// Data rujukan diagnostik (table diag_reference_data). Spec dari workshop manual yang
// agent diag-agent hanya boleh guna selepas admin sahkan (verified_by diisi).
// Trigger diag_reference_unverify_on_edit kosongkan verified_by/verified_at bila isi baris
// berubah, jadi "Sahkan" mesti update berasingan yang hanya sentuh verified_by/verified_at.

export const REFERENCE_CATEGORIES = ['pinout', 'voltan', 'rintangan', 'torque', 'dtc', 'tsb', 'prosedur']

// Kolum isi (bukan status). Sama dengan senarai yang trigger semak.
export const CONTENT_FIELDS = ['car_model_id', 'engine_variant', 'category', 'item', 'value', 'unit', 'condition', 'source']

export const STATUS_LABELS = { unverified: 'Belum disahkan', verified: 'Disahkan', inactive: 'Tidak aktif' }

export function referenceStatus(row) {
  if (!row || row.is_active === false) return 'inactive'
  return row.verified_by ? 'verified' : 'unverified'
}

function clean(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ')
}

function optional(value) {
  const text = clean(value)
  return text || null
}

// Bentuk payload isi untuk insert/update. Medan pilihan kosong jadi null supaya
// perbandingan dengan baris sedia ada konsisten (tiada '' vs null).
// `value` dan `condition` boleh berbilang baris (pinout, prosedur), jadi baris baru dikekalkan.
export function buildReferencePayload(form = {}) {
  // Kekalkan indentasi (pinout/prosedur), buang ruang di hujung baris dan baris kosong di awal/akhir.
  const multiline = (value) => {
    const lines = String(value ?? '').replace(/\r\n?/g, '\n').split('\n').map((line) => line.trimEnd())
    while (lines.length && !lines[0].trim()) lines.shift()
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop()
    if (lines.length === 1) lines[0] = lines[0].trim()
    return lines.join('\n') || null
  }
  return {
    car_model_id: form.car_model_id || null,
    engine_variant: optional(form.engine_variant),
    category: clean(form.category).toLowerCase(),
    item: clean(form.item),
    value: multiline(form.value) || '',
    unit: optional(form.unit),
    condition: multiline(form.condition),
    source: clean(form.source),
  }
}

export function validateReferencePayload(payload) {
  const errors = []
  if (!REFERENCE_CATEGORIES.includes(payload.category)) errors.push(`Kategori mesti salah satu: ${REFERENCE_CATEGORIES.join(', ')}`)
  if (!payload.item) errors.push('Item wajib diisi')
  if (!payload.value) errors.push('Nilai wajib diisi')
  if (!payload.source) errors.push('Sumber wajib diisi (nama manual dan muka surat)')
  return errors
}

// Adakah isi berubah berbanding baris asal? Kalau ya, pengesahan akan hilang (trigger).
export function contentChanged(original = {}, payload = {}) {
  return CONTENT_FIELDS.some((field) => (original[field] ?? null) !== (payload[field] ?? null))
}

// Untuk borang: bandingkan selepas kedua-dua belah dinormalkan, supaya baris lama yang
// tidak ditulis oleh UI ini (contoh seed SQL dengan unit '') tidak dikira berubah bila
// admin hanya buka dan simpan.
export function formChanged(original = {}, form = {}) {
  return contentChanged(buildReferencePayload(original), buildReferencePayload(form))
}

// Kunci untuk kesan baris berulang (model + varian + kategori + item + nilai + unit + keadaan).
export function referenceKey(row = {}) {
  return [row.car_model_id || '', row.engine_variant, row.category, row.item, row.value, row.unit, row.condition]
    .map((part) => String(part ?? '').trim().replace(/\s+/g, ' ').toLowerCase())
    .join('|')
}

export function filterReferences(rows = [], { carModelId = 'all', category = 'all', status = 'all', query = '' } = {}) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean)
  return rows.filter((row) => {
    if (carModelId === 'none' && row.car_model_id) return false
    if (carModelId !== 'all' && carModelId !== 'none' && row.car_model_id !== carModelId) return false
    if (category !== 'all' && row.category !== category) return false
    if (status !== 'all' && referenceStatus(row) !== status) return false
    if (!words.length) return true
    const haystack = [row.item, row.value, row.unit, row.condition, row.source, row.engine_variant].join(' ').toLowerCase()
    return words.every((word) => haystack.includes(word))
  })
}

// Kolum CSV import (sama dengan borang). brand/model/variant dipadankan dengan car_models;
// biarkan ketiga-tiganya kosong untuk data umum (tiada model).
export const CSV_COLUMNS = ['brand', 'model', 'variant', 'engine_variant', 'category', 'item', 'value', 'unit', 'condition', 'source']

const HEADER_ALIASES = {
  brand: 'brand', jenama: 'brand',
  model: 'model',
  variant: 'variant', 'model variant': 'variant',
  'engine variant': 'engine_variant', 'varian enjin': 'engine_variant', enjin: 'engine_variant',
  category: 'category', kategori: 'category',
  item: 'item',
  value: 'value', nilai: 'value',
  unit: 'unit',
  condition: 'condition', keadaan: 'condition', 'keadaan ujian': 'condition',
  source: 'source', sumber: 'source',
}

function headerKey(text) {
  return HEADER_ALIASES[String(text || '').trim().toLowerCase().replace(/[_\s]+/g, ' ')] || null
}

const AMBIGUOUS = Symbol('ambiguous')

function modelLookup(carModels = []) {
  // Dua model boleh jadi kunci sama selepas buang nama model dari variant
  // ("X50 1.5 TGDi" dan "1.5 TGDi"). Tanda sebagai samar supaya baris CSV ditolak, bukan diteka.
  // Kunci tanpa variant juga disimpan: CSV dengan variant kosong padan jika brand+model hanya ada satu.
  const map = new Map()
  const add = (key, item) => map.set(key, map.has(key) ? AMBIGUOUS : item)
  for (const item of carModels) {
    if (item.is_active === false) {
      const inactiveKey = `inactive:${carModelKey(item.brand, item.model, stripModelFromVariant(item.model, item.variant))}`
      if (!map.has(inactiveKey)) map.set(inactiveKey, item)
      continue
    }
    const variant = stripModelFromVariant(item.model, item.variant)
    add(carModelKey(item.brand, item.model, variant), item)
    add(`any:${carModelKey(item.brand, item.model, '')}`, item)
  }
  return map
}

// Baca CSV data rujukan. Pulangkan { rows, errors } di mana setiap baris ada payload
// (siap untuk insert, belum disahkan) atau senarai ralat. Baris yang sama dengan data
// sedia ada (atau berulang dalam fail) ditanda duplicate dan tidak diimport.
export function parseReferenceCsv(text, carModels = [], existing = []) {
  const table = parseCsv(text)
  if (!table.length) return { error: 'Fail CSV kosong.' }
  const header = table[0].map(headerKey)
  const missing = ['category', 'item', 'value', 'source'].filter((col) => !header.includes(col))
  if (missing.length) return { error: `Kolum wajib tiada: ${missing.join(', ')}. Kolum yang disokong: ${CSV_COLUMNS.join(', ')}.` }
  const models = modelLookup(carModels)
  const seen = new Set(existing.map(referenceKey))
  const rows = []
  table.slice(1).forEach((cells, index) => {
    const raw = {}
    header.forEach((key, col) => { if (key && raw[key] === undefined) raw[key] = cells[col] ?? '' })
    const errors = []
    let carModel = null
    const brand = clean(raw.brand)
    const model = clean(raw.model)
    const variant = clean(raw.variant)
    if (brand || model || variant) {
      if (!brand || !model) errors.push('Brand dan model mesti diisi bersama (atau kosongkan ketiga-tiga untuk data umum)')
      else {
        const found = (variant
          ? models.get(carModelKey(brand, model, stripModelFromVariant(model, variant)))
          : models.get(carModelKey(brand, model, '')) || models.get(`any:${carModelKey(brand, model, '')}`)) || null
        const label = [brand, model, variant].filter(Boolean).join(' ')
        if (found === AMBIGUOUS) errors.push(variant ? `Model "${label}" sepadan dengan lebih dari satu Car Model; betulkan senarai Car Model dulu` : `Model "${label}" ada beberapa variant dalam Car Model; isi kolum variant`)
        else if (!found && variant && models.has(`inactive:${carModelKey(brand, model, stripModelFromVariant(model, variant))}`)) errors.push(`Car Model "${label}" tidak aktif; aktifkan dulu dalam Car Model`)
        else if (!found) errors.push(`Model "${label}" tiada dalam senarai Car Model`)
        else carModel = found
      }
    }
    const payload = buildReferencePayload({ ...raw, car_model_id: carModel?.id || null })
    if (/^contoh\s*:/i.test(payload.item) || /^contoh\s*:/i.test(payload.source)) errors.push('Baris contoh dari template, tidak diimport')
    errors.push(...validateReferencePayload(payload))
    let duplicate = false
    if (!errors.length) {
      const key = referenceKey(payload)
      if (seen.has(key)) duplicate = true
      else seen.add(key)
    }
    // line = nombor baris dalam spreadsheet (header = 1). Tepat jika tiada baris kosong atau sel berbilang baris.
    rows.push({ line: index + 2, payload, carModel, errors, duplicate })
  })
  return { rows }
}

// Baris untuk template CSV.
export function referenceCsvTemplate() {
  return [
    CSV_COLUMNS,
    ['Proton', 'X70', '', '1.8 TGDi', 'voltan', 'Contoh: voltan bekalan sensor MAP', '5.0', 'V', 'Ignition ON, enjin mati', 'Contoh: Proton X70 Workshop Manual, bab EMS, ms 00'],
  ]
}
