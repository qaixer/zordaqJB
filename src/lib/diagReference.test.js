import test from 'node:test'
import assert from 'node:assert/strict'
import { buildReferencePayload, contentChanged, filterReferences, formChanged, referenceCsvTemplate, parseReferenceCsv, referenceStatus, validateReferencePayload } from './diagReference.js'

const carModels = [
  { id: 'x70', brand: 'Proton', model: 'X70', variant: '1.8 TGDi' },
  { id: 'x50', brand: 'Proton', model: 'X50', variant: 'X50 1.5 TGDi' },
]

test('status ikut is_active dan verified_by', () => {
  assert.equal(referenceStatus({ is_active: true, verified_by: null }), 'unverified')
  assert.equal(referenceStatus({ is_active: true, verified_by: 'u1' }), 'verified')
  assert.equal(referenceStatus({ is_active: false, verified_by: 'u1' }), 'inactive')
})

test('payload: medan pilihan kosong jadi null, kategori huruf kecil, value berbilang baris kekal', () => {
  const payload = buildReferencePayload({ category: ' Voltan ', item: ' MAP  supply ', value: 'Pin 1: 5V\r\n  Pin 2: GND ', unit: '', condition: '  ', source: 'Manual X70 ms 12', engine_variant: '' })
  assert.deepEqual(payload, { car_model_id: null, engine_variant: null, category: 'voltan', item: 'MAP supply', value: 'Pin 1: 5V\n  Pin 2: GND', unit: null, condition: null, source: 'Manual X70 ms 12' })
  assert.deepEqual(validateReferencePayload(payload), [])
})

test('sumber, item, nilai dan kategori wajib', () => {
  const errors = validateReferencePayload(buildReferencePayload({ category: 'lain', item: '', value: ' ', source: '' }))
  assert.equal(errors.length, 4)
})

test('contentChanged abaikan medan status, kesan perubahan isi', () => {
  const original = { car_model_id: 'x70', engine_variant: null, category: 'voltan', item: 'A', value: '5', unit: 'V', condition: null, source: 'S', verified_by: 'u1', is_active: true }
  assert.equal(contentChanged(original, buildReferencePayload(original)), false)
  assert.equal(contentChanged(original, buildReferencePayload({ ...original, value: '5.1' })), true)
  assert.equal(contentChanged(original, buildReferencePayload({ ...original, unit: '' })), true)
})

test('tapis ikut model, kategori, status dan carian', () => {
  const rows = [
    { id: 1, car_model_id: 'x70', category: 'voltan', item: 'MAP', value: '5', is_active: true, verified_by: 'u1' },
    { id: 2, car_model_id: 'x50', category: 'torque', item: 'Spark plug', value: '25', is_active: true, verified_by: null },
    { id: 3, car_model_id: null, category: 'dtc', item: 'P0300', value: 'Misfire', is_active: false, verified_by: null },
  ]
  assert.deepEqual(filterReferences(rows, { carModelId: 'x70' }).map((r) => r.id), [1])
  assert.deepEqual(filterReferences(rows, { carModelId: 'none' }).map((r) => r.id), [3])
  assert.deepEqual(filterReferences(rows, { status: 'unverified' }).map((r) => r.id), [2])
  assert.deepEqual(filterReferences(rows, { status: 'inactive' }).map((r) => r.id), [3])
  assert.deepEqual(filterReferences(rows, { category: 'torque', query: 'spark' }).map((r) => r.id), [2])
})

test('CSV: padan model, tolak model tak dikenali, data umum dibenarkan, pendua dilangkau', () => {
  const csv = [
    'Brand,Model,Variant,Varian enjin,Kategori,Item,Nilai,Unit,Keadaan ujian,Sumber',
    'Proton,X70,1.8 TGDi,,voltan,MAP supply,5.0,V,IGN ON,Manual X70 ms 10',
    'proton,x50,1.5 TGDi,,TORQUE,Spark plug,25,Nm,,Manual X50 ms 3',
    'Proton,X90,,,voltan,MAP supply,5.0,V,,Manual',
    ',,,,dtc,P0300,Random misfire,,,SAE J2012',
    'Proton,X70,1.8 TGDi,,voltan,MAP supply,5.0,V,IGN ON,Manual X70 ms 10',
    'Proton,X70,1.8 TGDi,,voltan,MAP ground,0,V,,',
    'Proton,X70,1.8 TGDi,,rintangan,ECT,2.5,kΩ,20°C,Manual X70 ms 11',
  ].join('\n')
  const existing = [{ car_model_id: 'x70', category: 'rintangan', item: 'ECT', value: '2.5', unit: 'kΩ', condition: '20°C' }]
  const { rows, error } = parseReferenceCsv(csv, carModels, existing)
  assert.equal(error, undefined)
  assert.equal(rows[0].payload.car_model_id, 'x70')
  assert.equal(rows[1].payload.car_model_id, 'x50')
  assert.equal(rows[1].payload.category, 'torque')
  assert.ok(rows[2].errors[0].includes('tiada dalam senarai Car Model'))
  assert.equal(rows[3].payload.car_model_id, null)
  assert.deepEqual(rows[3].errors, [])
  assert.equal(rows[4].duplicate, true)
  assert.ok(rows[5].errors.some((e) => e.includes('Sumber')))
  assert.equal(rows[6].duplicate, true)
  assert.equal(rows[6].line, 7)
})

test('CSV tanpa kolum wajib ditolak', () => {
  assert.ok(parseReferenceCsv('Brand,Model,Item\nProton,X70,MAP', carModels).error.includes('source'))
  assert.ok(parseReferenceCsv('', carModels).error)
})

test('CSV: model samar (variant sama selepas buang nama model) ditolak', () => {
  const models = [...carModels, { id: 'x50b', brand: 'Proton', model: 'X50', variant: '1.5 TGDi' }]
  const { rows } = parseReferenceCsv('brand,model,variant,category,item,value,source\nProton,X50,1.5 TGDi,torque,Plug,25,Manual', models)
  assert.equal(rows[0].payload.car_model_id, null)
  assert.ok(rows[0].errors[0].includes('lebih dari satu'))
})

test('CSV: variant kosong padan brand+model jika hanya satu, samar jika banyak', () => {
  const models = [...carModels, { id: 'x70b', brand: 'Proton', model: 'X70', variant: '1.5 TGDi' }]
  const csv = 'brand,model,variant,category,item,value,source\nProton,X50,,torque,Plug,25,Manual\nProton,X70,,torque,Plug,25,Manual'
  const { rows } = parseReferenceCsv(csv, models)
  assert.equal(rows[0].payload.car_model_id, 'x50')
  assert.ok(rows[1].errors[0].includes('isi kolum variant'))
})

test('CSV: baris contoh template ditolak', () => {
  const csv = referenceCsvTemplate().map((r) => r.join(',')).join('\n')
  const { rows } = parseReferenceCsv(csv, carModels)
  assert.ok(rows[0].errors.some((e) => e.includes('contoh')))
})

test('formChanged: baris lama tidak dinormalkan tidak dikira berubah', () => {
  const seeded = { car_model_id: 'x70', engine_variant: '', category: 'voltan', item: 'MAP ', value: '5', unit: '', condition: null, source: 'S' }
  assert.equal(formChanged(seeded, { ...seeded }), false)
  assert.equal(formChanged(seeded, { ...seeded, value: '5.1' }), true)
})

test('CSV: model tidak aktif tidak dipadankan', () => {
  const models = [{ id: 'old', brand: 'Proton', model: 'Saga', variant: 'BLM', is_active: false }, { id: 'new', brand: 'Proton', model: 'Saga', variant: 'VVT' }]
  const { rows } = parseReferenceCsv('brand,model,variant,category,item,value,source\nProton,Saga,,torque,Plug,25,Manual\nProton,Saga,BLM,torque,Plug,25,Manual', models)
  assert.equal(rows[0].payload.car_model_id, 'new')
  assert.ok(rows[1].errors[0].includes('tiada dalam senarai'))
})
