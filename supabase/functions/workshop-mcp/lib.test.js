// node --test supabase/functions/workshop-mcp/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addDays, bearerToken, ilikePattern, isIsoDate, isTime, mytDayRangeUtc, negotiateProtocolVersion,
  normalizePlateNo, optionalInt, requireDate, requireEnum, requireString, toolResult, ToolInputError,
  LATEST_PROTOCOL_VERSION,
} from './lib.js'

test('normalizePlateNo buang ruang & simbol, huruf besar', () => {
  assert.equal(normalizePlateNo(' jqa 1234 '), 'JQA1234')
  assert.equal(normalizePlateNo('w-1-x'), 'W1X')
})

test('negotiateProtocolVersion', () => {
  assert.equal(negotiateProtocolVersion('2025-06-18'), '2025-06-18')
  assert.equal(negotiateProtocolVersion('1999-01-01'), LATEST_PROTOCOL_VERSION)
  assert.equal(negotiateProtocolVersion(undefined), LATEST_PROTOCOL_VERSION)
})

test('isIsoDate tolak tarikh tak wujud', () => {
  assert.equal(isIsoDate('2026-12-16'), true)
  assert.equal(isIsoDate('2026-02-30'), false)
  assert.equal(isIsoDate('16/12/2026'), false)
  assert.equal(isTime('09:30'), true)
  assert.equal(isTime('24:00'), false)
})

test('addDays & julat hari MYT', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
  assert.deepEqual(mytDayRangeUtc('2026-12-16'), { start: '2026-12-15T16:00:00.000Z', end: '2026-12-16T16:00:00.000Z' })
})

test('validator input', () => {
  assert.equal(requireString({ a: '  hi ' }, 'a'), 'hi')
  assert.throws(() => requireString({}, 'a'), ToolInputError)
  assert.equal(requireString({}, 'a', { optional: true }), undefined)
  assert.throws(() => requireString({ a: 'x'.repeat(11) }, 'a', { max: 10 }), ToolInputError)
  assert.equal(requireEnum({ s: 'Siap' }, 's', ['Siap']), 'Siap')
  assert.throws(() => requireEnum({ s: 'Done' }, 's', ['Siap']), ToolInputError)
  assert.throws(() => requireDate({ d: '2026-13-01' }, 'd'), ToolInputError)
  assert.equal(optionalInt({}, 'n', { min: 1, max: 5, fallback: 3 }), 3)
  assert.throws(() => optionalInt({ n: 9 }, 'n', { min: 1, max: 5, fallback: 3 }), ToolInputError)
})

test('ilikePattern escape wildcard & aksara .or()', () => {
  assert.equal(ilikePattern('50%_off'), '%50\\%\\_off%')
  assert.equal(ilikePattern('a,b(c)'), '%a b c%')
})

test('bearerToken', () => {
  assert.equal(bearerToken('Bearer abc.def'), 'abc.def')
  assert.equal(bearerToken('Basic xyz'), '')
  assert.equal(bearerToken(null), '')
})

test('toolResult', () => {
  const ok = toolResult({ a: 1 })
  assert.equal(ok.isError, false)
  assert.deepEqual(ok.structuredContent, { a: 1 })
  const err = toolResult('nope', { isError: true })
  assert.equal(err.isError, true)
  assert.equal(err.structuredContent, undefined)
})
