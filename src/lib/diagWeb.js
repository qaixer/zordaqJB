// Fungsi tulen untuk skrin diagnostik (backend: supabase/functions/diag-web).

export const CASE_STATUS = {
  buka: { label: 'Open', tone: 'blue' },
  menunggu_ujian: { label: 'Waiting for tests', tone: 'amber' },
  menunggu_semakan: { label: 'Waiting for verification', tone: 'amber' },
  selesai: { label: 'Verified', tone: 'green' },
  batal: { label: 'Cancelled', tone: 'neutral' },
}
export const OPEN_STATUSES = ['buka', 'menunggu_ujian']
export const ACTIVE_STATUSES = [...OPEN_STATUSES, 'menunggu_semakan']
export const STEP_STATUS = {
  dicadang: { label: 'To do', tone: 'amber' },
  dibuat: { label: 'Done', tone: 'green' },
  dilangkau: { label: 'Skipped', tone: 'neutral' },
}
export const RESULT_FLAG = {
  normal: { label: 'Normal', tone: 'green' },
  tak_normal: { label: 'Abnormal', tone: 'red' },
  tak_pasti: { label: 'Not sure', tone: 'neutral' },
}
export const CAUSE_LEVEL = {
  disahkan: { label: 'Disahkan', tone: 'green' },
  mungkin: { label: 'Mungkin', tone: 'amber' },
  boleh_jadi: { label: 'Boleh jadi', tone: 'neutral' },
}

// "p0301, P0420 p0301" -> ['P0301', 'P0420']. Format kod disemak semula oleh server.
export function parseDtcs(value = '') {
  const codes = String(value).toUpperCase().split(/[\s,;]+/).filter(Boolean)
  const invalid = codes.filter((code) => !/^[PBCU][0-9][0-9A-F]{3}$/.test(code))
  return { codes: [...new Set(codes)], invalid }
}

export function caseFormValues(item) {
  return {
    car_model_id: item.car_model_id || '',
    engine_variant: item.engine_variant || '',
    mileage_km: item.mileage_km == null ? '' : String(item.mileage_km),
    dtcs: (item.dtcs || []).join(', '),
    symptoms: item.symptoms || '',
    conditions: item.conditions || '',
  }
}

// Hantar hanya medan yang benar-benar diubah: AI atau bot boleh mengisi medan lain semasa borang dibuka.
export function casePatch(item, draft = {}, engineConfirmed = false) {
  const saved = caseFormValues(item)
  const changed = (key) => draft[key] !== undefined && String(draft[key]).trim() !== saved[key].trim()
  const patch = {}
  for (const key of ['symptoms', 'conditions']) if (changed(key)) patch[key] = draft[key].trim()
  if (changed('car_model_id')) patch.car_model_id = draft.car_model_id || null
  if (changed('dtcs')) {
    const { codes, invalid } = parseDtcs(draft.dtcs)
    if (invalid.length) return { error: `Not a DTC code: ${invalid.join(', ')}` }
    patch.dtcs = codes
  }
  if (changed('mileage_km')) {
    const raw = String(draft.mileage_km).replace(/[,\s]/g, '')
    if (raw && !/^\d{1,7}$/.test(raw)) return { error: 'Mileage must be a whole number in km.' }
    if (raw !== saved.mileage_km) patch.mileage_km = raw ? Number(raw) : null
  }
  // Enjin dihantar juga bila belum disahkan orang (nilai sama pun). KECUALI bila model ditukar: enjin lama
  // tidak boleh disahkan untuk kereta lain, server akan mengosongkannya.
  const swapped = Boolean(item.car_model_id) && 'car_model_id' in patch
  const engine = String(draft.engine_variant ?? saved.engine_variant).trim()
  if (changed('engine_variant') || (engine && !engineConfirmed && !swapped)) {
    patch.engine_variant = engine
  }
  return { patch }
}

// Tukar model atau saiz enjin membuang nilai rujukan pada langkah lama.
export function discardsReferences(item, patch) {
  if (item.car_model_id && 'car_model_id' in patch && patch.car_model_id !== item.car_model_id) return true
  return Boolean(item.engine_variant) && 'engine_variant' in patch && patch.engine_variant !== item.engine_variant
}

// Id permintaan kekal selagi kandungan sama dan server belum memberi jawapan muktamad,
// supaya "cuba lagi" selepas rangkaian putus tidak diproses (dan dibayar) dua kali.
export function pendingRequest(pending, signature, makeId) {
  return pending?.signature === signature ? pending : { signature, id: makeId() }
}

// Ralat 4xx daripada diag-web = server sudah memutuskan. Tiada jawapan atau 5xx = tidak pasti.
export function isDefinitive(status, code) {
  return Boolean(code) && status >= 400 && status < 500
}

export function latestByStep(explanations = []) {
  return explanations.reduce((all, item) => ({ ...all, [item.step_id]: item }), {})
}
