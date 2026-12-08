import { normalizePlateNo } from './jobCards.js'

// Model kereta disahkan (table car_models). vehicles.car_model_id hanya diset oleh staff
// dari skrin job card. Teks vehicles.car_model / appointments.car_model = apa customer taip.

// Buang nama model yang diulang di depan variant ("EXORA" + "EXORA CVT" -> "CVT").
export function stripModelFromVariant(model, variant) {
  const m = String(model || '').trim()
  const v = String(variant || '').trim()
  if (m && v.toLowerCase().startsWith(`${m.toLowerCase()} `)) return v.slice(m.length).trim()
  return v
}

export function carModelName(carModel) {
  if (!carModel) return ''
  return [String(carModel.model || '').trim(), stripModelFromVariant(carModel.model, carModel.variant)].filter(Boolean).join(' ')
}

export function carModelFullName(carModel) {
  if (!carModel) return ''
  return [carModel.brand, carModelName(carModel)].map((part) => String(part || '').trim()).filter(Boolean).join(' ')
}

export function findCarModel(carModels = [], id) {
  if (!id) return null
  return carModels.find((item) => item.id === id) || null
}

export function findVehicle(vehicles = [], plateNo) {
  const plate = normalizePlateNo(plateNo)
  if (!plate) return null
  return vehicles.find((item) => normalizePlateNo(item.plate_no) === plate) || null
}

// Nama untuk dipaparkan: model disahkan kalau ada, kalau tiada jatuh balik ke teks lama.
export function vehicleModelLabel(vehicle, carModels = [], fallback = '') {
  const verified = findCarModel(carModels, vehicle?.car_model_id)
  if (verified) return carModelFullName(verified)
  return String(vehicle?.car_model || fallback || '').trim()
}

function compareText(a, b) {
  return String(a || '').localeCompare(String(b || ''), 'en', { sensitivity: 'base', numeric: true })
}

// Senarai untuk dropdown: aktif sahaja (kecuali yang sedang dipilih), ditapis ikut carian,
// dikumpul ikut brand kemudian model.
export function groupCarModels(carModels = [], query = '', keepId = null) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean)
  const rows = carModels
    .filter((item) => item.is_active !== false || item.id === keepId)
    .filter((item) => {
      if (!words.length) return true
      const haystack = `${item.brand} ${item.model} ${item.variant} ${item.notes || ''}`.toLowerCase()
      return words.every((word) => haystack.includes(word))
    })
    .sort((a, b) => compareText(a.brand, b.brand) || compareText(a.model, b.model) || (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0) || compareText(a.variant, b.variant))
  const groups = []
  for (const item of rows) {
    let brand = groups.find((group) => compareText(group.brand, item.brand) === 0)
    if (!brand) { brand = { brand: item.brand, models: [] }; groups.push(brand) }
    let model = brand.models.find((group) => compareText(group.model, item.model) === 0)
    if (!model) { model = { model: item.model, items: [] }; brand.models.push(model) }
    model.items.push(item)
  }
  return groups
}

export function brandSuggestions(carModels = []) {
  const seen = new Map()
  for (const item of carModels) {
    const brand = String(item.brand || '').trim()
    if (brand && !seen.has(brand.toLowerCase())) seen.set(brand.toLowerCase(), brand)
  }
  return [...seen.values()].sort(compareText)
}

// Padan ejaan jenama dengan jenama sedia ada ("perodua" -> "Perodua").
export function canonicalBrand(brand, carModels = []) {
  const value = String(brand || '').trim().replace(/\s+/g, ' ')
  const existing = brandSuggestions(carModels).find((item) => item.toLowerCase() === value.toLowerCase())
  if (existing) return existing
  // Jenama baru ditaip huruf kecil semua -> huruf besar di awal setiap perkataan ("perodua" -> "Perodua").
  return value === value.toLowerCase() ? value.replace(/(^|[\s-])([a-z])/g, (_, sep, letter) => sep + letter.toUpperCase()) : value
}

export function carModelKey(brand, model, variant = '') {
  return [brand, model, variant].map((part) => String(part || '').trim().replace(/\s+/g, ' ').toLowerCase()).join('|')
}

function compact(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '')
}

// Teras nama model untuk dibanding: buang tahun di depan ("2024 X50") dan "ALL-NEW".
function coreModel(model) {
  return compact(String(model || '').replace(/^\s*(19|20)\d{2}\s+/, '').replace(/all[\s-]*new/gi, ''))
}

// true bila model yang customer taip nampak lain dari rekod (jenama/model berbeza).
// Kosong di mana-mana pihak = tiada amaran.
export function modelMismatch(customerText, carModel) {
  const typed = compact(customerText)
  if (!typed || !carModel) return false
  const core = coreModel(carModel.model)
  const brand = compact(carModel.brand)
  if (core && (typed.includes(core) || (typed.length >= 2 && core.includes(typed)))) return false
  if (brand && typed === brand) return false
  return true
}
