import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildCheckpoints, checkpointLabel, cleanMileage, groupForImport, isServiceItem, matchCarModel, parseCsv, parseScheduleCsv, serviceSuggestion } from './serviceSchedule.js'

const csv = `﻿Model,Variant,Mileage (km),Tempoh (bulan),Servis,No.,Item,Harga (RM)
2024 X50,1.5T / 1.5 TGDi,"1,000",1,"1,000 km / 1 month",1,PGO Fully Synthetic 5L,194.00
2024 X50,1.5T / 1.5 TGDi,"1,000",1,"1,000 km / 1 month",2,Service Labour,0.00
2024 X50,1.5T / 1.5 TGDi,"1,000",1,"1,000 km / 1 month",3,Service Tax 8%,0.00
2024 X50,1.5T / 1.5 TGDi,"1,000",1,"1,000 km / 1 month",4,Grand Total,249.51
2024 X50,1.5T / 1.5 TGDi,"80,000",48,"80,000 km / 48 months",11,Spark Plugs,117.45
2024 X50,1.5T / 1.5 TGDi,"80,000",48,"80,000 km / 48 months",11,Spark Plugs,117.45
EXORA,EXORA CVT,"10,000",6,"10,000 km / 6 months",1,"Engine Oil, 4L",100.00
`

test('parseCsv handles quotes, commas and BOM', () => {
  const rows = parseCsv('a,"b, c","d ""x"""\r\n1,2,3\n')
  assert.deepEqual(rows, [['a', 'b, c', 'd "x"'], ['1', '2', '3']])
})

test('non-parts rows are not service items', () => {
  assert.equal(isServiceItem('Service Labour'), false)
  assert.equal(isServiceItem('Service Tax 8%'), false)
  assert.equal(isServiceItem('Grand Total'), false)
  assert.equal(isServiceItem('Engine Oil Filter'), true)
  assert.equal(isServiceItem(''), false)
})

test('parseScheduleCsv drops labour/tax/total, duplicates and price', () => {
  const { entries, skipped, error } = parseScheduleCsv(csv)
  assert.equal(error, undefined)
  assert.equal(skipped, 4)
  assert.deepEqual(entries.map((e) => [e.model, e.mileage_km, e.months, e.item]), [
    ['2024 X50', 1000, 1, 'PGO Fully Synthetic 5L'],
    ['2024 X50', 80000, 48, 'Spark Plugs'],
    ['EXORA', 10000, 6, 'Engine Oil, 4L'],
  ])
  assert.equal('price' in entries[0], false)
})

test('parseScheduleCsv reports missing columns', () => {
  assert.match(parseScheduleCsv('Foo,Bar\n1,2').error, /model/)
})

test('matchCarModel accepts trimmed variant names', () => {
  const models = [
    { id: 'exora-cvt', brand: 'Proton', model: 'EXORA', variant: 'CVT' },
    { id: 'x50', brand: 'Proton', model: '2024 X50', variant: '1.5T / 1.5 TGDi' },
  ]
  assert.equal(matchCarModel(models, 'Proton', 'EXORA', 'EXORA CVT')?.id, 'exora-cvt')
  assert.equal(matchCarModel(models, 'proton', '2024 x50', '1.5T / 1.5 TGDi')?.id, 'x50')
  assert.equal(matchCarModel(models, 'Perodua', 'EXORA', 'CVT'), null)
  const groups = groupForImport(parseScheduleCsv(csv).entries, models, 'Proton')
  assert.deepEqual(groups.map((g) => [g.model, g.carModel?.id, g.rows.length]), [['2024 X50', 'x50', 2], ['EXORA', 'exora-cvt', 1]])
})

const rows = []
for (let km = 10000; km <= 200000; km += 10000) {
  rows.push({ mileage_km: km, months: km / 10000 * 6, item: 'Engine Oil', sort_order: 1 })
  if (km % 40000 === 0) rows.push({ mileage_km: km, months: km / 10000 * 6, item: 'Spark Plugs', sort_order: 2 })
}
rows.push({ mileage_km: 1000, months: 1, item: 'Engine Oil', sort_order: 1 })
const checkpoints = buildCheckpoints(rows)

test('buildCheckpoints sorts by mileage and item order', () => {
  assert.equal(checkpoints[0].mileage_km, 1000)
  assert.deepEqual(checkpoints.find((cp) => cp.mileage_km === 40000).items, ['Engine Oil', 'Spark Plugs'])
  assert.equal(checkpointLabel(checkpoints[4]), '40,000 km / 24 months')
})

test('serviceSuggestion picks nearest checkpoint, ties go up', () => {
  assert.equal(serviceSuggestion(checkpoints, 87400).current.mileage_km, 90000)
  assert.equal(serviceSuggestion(checkpoints, 83000).current.mileage_km, 80000)
  assert.equal(serviceSuggestion(checkpoints, 85000).current.mileage_km, 90000)
  assert.equal(serviceSuggestion(checkpoints, 800).current.mileage_km, 1000)
  const s = serviceSuggestion(checkpoints, 38500)
  assert.equal(s.current.mileage_km, 40000)
  assert.equal(s.next.mileage_km, 50000)
  assert.equal(s.estimated, false)
  assert.equal(serviceSuggestion(checkpoints, 200000).next, null)
})

test('serviceSuggestion repeats the cycle past the schedule and marks it estimated', () => {
  const s = serviceSuggestion(checkpoints, 238000)
  assert.equal(s.estimated, true)
  assert.equal(s.current.mileage_km, 240000)
  assert.deepEqual(s.current.items, ['Engine Oil', 'Spark Plugs'])
  assert.equal(s.next.mileage_km, 250000)
  const end = serviceSuggestion(checkpoints, 398000)
  assert.equal(end.current.mileage_km, 400000)
  assert.equal(end.next.mileage_km, 410000)
})

test('serviceSuggestion returns null without data or mileage', () => {
  assert.equal(serviceSuggestion([], 50000), null)
  assert.equal(serviceSuggestion(checkpoints, ''), null)
  assert.equal(serviceSuggestion(checkpoints, 0), null)
})

test('cleanMileage strips separators', () => {
  assert.equal(cleanMileage('87,400 km'), 87400)
  assert.equal(cleanMileage(''), null)
})

test('editor helpers: model/variant options, default months, move item', async () => {
  const { modelOptions, variantOptions, defaultMonths, moveItem } = await import('./serviceSchedule.js')
  const models = [
    { id: 'a', brand: 'Proton', model: 'X70', variant: '1.8 TGDi 2WD' },
    { id: 'b', brand: 'Proton', model: 'X70', variant: '1.5 TGDi 2WD' },
    { id: 'c', brand: 'Proton', model: '2024 X50', variant: '1.5T' },
    { id: 'd', brand: 'Perodua', model: 'Myvi', variant: 'Gen 3' },
  ]
  assert.deepEqual(modelOptions(models, 'proton'), ['2024 X50', 'X70'])
  assert.deepEqual(variantOptions(models, 'Proton', 'x70').map((m) => m.id), ['b', 'a'])
  assert.equal(defaultMonths(1000), 1)
  assert.equal(defaultMonths(90000), 54)
  assert.equal(defaultMonths(''), null)
  const items = [{ id: 'p', sort_order: 1 }, { id: 'q', sort_order: 2 }, { id: 'r', sort_order: 3 }]
  assert.deepEqual(moveItem(items, 2, -1), [{ id: 'r', sort_order: 2 }, { id: 'q', sort_order: 3 }])
  assert.deepEqual(moveItem(items, 0, -1), [])
})
