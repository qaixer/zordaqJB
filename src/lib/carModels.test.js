import { test } from 'node:test'
import assert from 'node:assert/strict'
import { stripModelFromVariant, canonicalBrand, carModelFullName, carModelKey, carModelName, findVehicle, groupCarModels, modelMismatch, vehicleModelLabel } from './carModels.js'

const models = [
  { id: 'x70-15', brand: 'Proton', model: 'X70', variant: '1.5 TGDi 2WD', is_active: true },
  { id: 'x70-18', brand: 'Proton', model: 'X70', variant: '1.8 TGDi 2WD', is_active: true },
  { id: 'saga-at', brand: 'Proton', model: 'SAGA', variant: 'SAGA AT', is_active: true },
  { id: 'x50-2024', brand: 'Proton', model: '2024 X50', variant: '1.5T / 1.5 TGDi', is_active: true },
  { id: 'myvi', brand: 'Perodua', model: 'Myvi', variant: '1.5', notes: '2NR-VE', is_active: true },
  { id: 'old', brand: 'Proton', model: 'Wira', variant: '', is_active: false },
]

test('names join model and variant, full name adds brand', () => {
  assert.equal(carModelName(models[0]), 'X70 1.5 TGDi 2WD')
  assert.equal(carModelFullName(models[0]), 'Proton X70 1.5 TGDi 2WD')
  assert.equal(carModelName({ model: 'Civic', variant: '' }), 'Civic')
  assert.equal(carModelName(null), '')
})

test('vehicle label prefers verified model and falls back to old text', () => {
  assert.equal(vehicleModelLabel({ car_model_id: 'x70-15', car_model: 'x70 hitam' }, models), 'Proton X70 1.5 TGDi 2WD')
  assert.equal(vehicleModelLabel({ car_model_id: null, car_model: 'Exora' }, models), 'Exora')
  assert.equal(vehicleModelLabel({ car_model_id: 'missing', car_model: 'Exora' }, models), 'Exora')
  assert.equal(vehicleModelLabel(null, models, 'Iriz'), 'Iriz')
  assert.equal(vehicleModelLabel(undefined, models), '')
})

test('vehicle lookup normalises plate number', () => {
  const vehicles = [{ plate_no: 'JRX1234' }]
  assert.equal(findVehicle(vehicles, 'jrx 1234')?.plate_no, 'JRX1234')
  assert.equal(findVehicle(vehicles, ''), null)
})

test('dropdown groups by brand then model and hides inactive rows', () => {
  const groups = groupCarModels(models)
  assert.deepEqual(groups.map((group) => group.brand), ['Perodua', 'Proton'])
  const proton = groups[1]
  assert.deepEqual(proton.models.map((group) => group.model), ['2024 X50', 'SAGA', 'X70'])
  assert.equal(proton.models[2].items.length, 2)
  assert.ok(!JSON.stringify(groups).includes('Wira'))
  assert.ok(JSON.stringify(groupCarModels(models, '', 'old')).includes('Wira'))
})

test('dropdown search matches every word across brand, model, variant and notes', () => {
  assert.deepEqual(groupCarModels(models, 'x70 1.8').flatMap((g) => g.models.flatMap((m) => m.items.map((i) => i.id))), ['x70-18'])
  assert.deepEqual(groupCarModels(models, '2nr').flatMap((g) => g.models.flatMap((m) => m.items.map((i) => i.id))), ['myvi'])
  assert.deepEqual(groupCarModels(models, 'honda'), [])
})

test('brand spelling follows existing brands and duplicate keys ignore case and spaces', () => {
  assert.equal(canonicalBrand(' perodua ', models), 'Perodua')
  assert.equal(canonicalBrand('Honda', models), 'Honda')
  assert.equal(canonicalBrand('mercedes-benz', models), 'Mercedes-Benz')
  assert.equal(canonicalBrand('BMW', models), 'BMW')
  assert.equal(carModelKey('perodua', 'myvi ', ' 1.5'), carModelKey('Perodua', 'Myvi', '1.5'))
})

test('mismatch warning only when customer text names a different model', () => {
  const x70 = models[0]
  assert.equal(modelMismatch('X70', x70), false)
  assert.equal(modelMismatch('proton x-70 1.8', x70), false)
  assert.equal(modelMismatch('Proton', x70), false)
  assert.equal(modelMismatch('', x70), false)
  assert.equal(modelMismatch('Exora', x70), true)
  assert.equal(modelMismatch('Myvi', x70), true)
  assert.equal(modelMismatch('X50', models[3]), false)
  assert.equal(modelMismatch('saga blm', models[2]), false)
})

test('variant that repeats the model name is shown once', () => {
  assert.equal(carModelName({ model: 'EXORA', variant: 'EXORA CVT' }), 'EXORA CVT')
  assert.equal(carModelName({ model: 'Saga', variant: 'SAGA AT' }), 'Saga AT')
  assert.equal(carModelName({ model: 'Civic', variant: '' }), 'Civic')
  assert.equal(stripModelFromVariant('X70', '1.5 TGDi 2WD'), '1.5 TGDi 2WD')
  assert.equal(stripModelFromVariant('Myvi', 'Myvi 1.5'), '1.5')
})
