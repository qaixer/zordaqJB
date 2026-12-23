import assert from 'node:assert/strict'
import test from 'node:test'
import { casePatch, discardsReferences, isDefinitive, latestByStep, parseDtcs, pendingRequest } from './diagWeb.js'

const item = { car_model_id: 'm1', engine_variant: '1.5 TGDi', mileage_km: 87400, dtcs: ['P0301'], symptoms: 'Misfire', conditions: null }

test('parseDtcs: seragam, buang pendua, kesan kod salah', () => {
  assert.deepEqual(parseDtcs('p0301, P0420;p0301'), { codes: ['P0301', 'P0420'], invalid: [] })
  assert.deepEqual(parseDtcs('P03 01').invalid, ['P03', '01'])
  assert.deepEqual(parseDtcs(''), { codes: [], invalid: [] })
})

test('casePatch: hanya medan yang diubah', () => {
  assert.deepEqual(casePatch(item, {}, true), { patch: {} })
  assert.deepEqual(casePatch(item, { symptoms: 'Misfire ', mileage_km: '87,400' }, true), { patch: {} })
  assert.deepEqual(casePatch(item, { mileage_km: '', dtcs: 'p0420' }, true), { patch: { dtcs: ['P0420'], mileage_km: null } })
})

test('casePatch: enjin disahkan walaupun nilai tidak berubah', () => {
  assert.deepEqual(casePatch(item, {}, false), { patch: { engine_variant: '1.5 TGDi' } })
  assert.deepEqual(casePatch({ ...item, engine_variant: null }, {}, false), { patch: {} })
})

test('casePatch: tukar model tidak mengesahkan enjin lama', () => {
  assert.deepEqual(casePatch(item, { car_model_id: 'm2' }, true), { patch: { car_model_id: 'm2' } })
  assert.deepEqual(casePatch(item, { car_model_id: 'm2' }, false), { patch: { car_model_id: 'm2' } })
  assert.deepEqual(casePatch(item, { car_model_id: 'm2', engine_variant: '2.0' }, true), { patch: { car_model_id: 'm2', engine_variant: '2.0' } })
  assert.deepEqual(casePatch({ ...item, car_model_id: null }, { car_model_id: 'm2' }, false), { patch: { car_model_id: 'm2', engine_variant: '1.5 TGDi' } })
})

test('casePatch: input salah ditolak', () => {
  assert.match(casePatch(item, { dtcs: 'abc' }, true).error, /ABC/)
  assert.match(casePatch(item, { mileage_km: '12k' }, true).error, /Mileage/)
})

test('discardsReferences', () => {
  assert.equal(discardsReferences(item, { car_model_id: 'm2' }), true)
  assert.equal(discardsReferences(item, { engine_variant: '1.8' }), true)
  assert.equal(discardsReferences(item, { engine_variant: '1.5 TGDi' }), false)
  assert.equal(discardsReferences({ car_model_id: null, engine_variant: null }, { car_model_id: 'm2', engine_variant: '1.5' }), false)
})

test('pendingRequest: id sama untuk kandungan sama', () => {
  let n = 0
  const make = () => `id-${++n}`
  const first = pendingRequest(undefined, 'a', make)
  assert.equal(pendingRequest(first, 'a', make).id, 'id-1')
  assert.equal(pendingRequest(first, 'b', make).id, 'id-2')
})

test('isDefinitive dan latestByStep', () => {
  assert.equal(isDefinitive(409, 'sibuk'), true)
  assert.equal(isDefinitive(500, 'dalaman'), false)
  assert.equal(isDefinitive(undefined, undefined), false)
  assert.deepEqual(latestByStep([{ step_id: 's', id: 1 }, { step_id: 's', id: 2 }]), { s: { step_id: 's', id: 2 } })
})
