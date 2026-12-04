import { test } from 'node:test'
import assert from 'node:assert/strict'
import { whatsappNumber } from './jobCards.js'

test('Malaysian mobile numbers get the 60 country code', () => {
  assert.equal(whatsappNumber('012-345 6789'), '60123456789')
  assert.equal(whatsappNumber('0136846519'), '60136846519')
  assert.equal(whatsappNumber('011-2843 1056'), '601128431056')
  assert.equal(whatsappNumber('12-345 6789'), '60123456789')
  assert.equal(whatsappNumber('1128431056'), '601128431056')
})

test('numbers already in Malaysian international format are kept', () => {
  assert.equal(whatsappNumber('+60177409414'), '60177409414')
  assert.equal(whatsappNumber('+60 11-2843 1056'), '601128431056')
  assert.equal(whatsappNumber('60123456789'), '60123456789')
  assert.equal(whatsappNumber('0060123456789'), '60123456789')
})

test('8-digit Singapore numbers get the 65 country code', () => {
  assert.equal(whatsappNumber('9123 4567'), '6591234567')
  assert.equal(whatsappNumber('81234567'), '6581234567')
  assert.equal(whatsappNumber('6123-4567'), '6561234567')
  assert.equal(whatsappNumber('3123 4567'), '6531234567')
})

test('numbers already in Singapore international format are kept', () => {
  assert.equal(whatsappNumber('+65 9123 4567'), '6591234567')
  assert.equal(whatsappNumber('6591234567'), '6591234567')
  assert.equal(whatsappNumber('0065 9123 4567'), '6591234567')
})

test('empty or unrecognised input', () => {
  assert.equal(whatsappNumber(''), '')
  assert.equal(whatsappNumber(null), '')
  assert.equal(whatsappNumber('no number'), '')
  assert.equal(whatsappNumber('+44 20 7946 0958'), '442079460958')
})
