import assert from 'node:assert/strict'
import { createHmac } from 'node:crypto'
import { describe, it } from 'node:test'

import { verifyWebhook } from '../src/webhook.js'

const SECRET = 'a'.repeat(64)
const NOW = 1_800_000_000
const BODY = JSON.stringify({ event: 'payment.finished', paymentId: '6a0000000000000000000001', underpaid: false })

const sign = (body, ts = NOW, secret = SECRET) => createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex')

const headersFor = (body, overrides = {}) => ({
  'x-liddie-sig': sign(body),
  'x-liddie-timestamp': String(NOW),
  'x-liddie-event': 'payment.finished',
  'x-liddie-delivery-id': '6a0000000000000000000001:payment.finished',
  ...overrides,
})

describe('verifyWebhook', () => {
  it('should accept a correctly signed, fresh delivery', () => {
    const result = verifyWebhook({ rawBody: Buffer.from(BODY), headers: headersFor(BODY), secret: SECRET, nowSeconds: NOW })
    assert.equal(result.ok, true)
    assert.equal(result.event, 'payment.finished')
    assert.equal(result.deliveryId, '6a0000000000000000000001:payment.finished')
    assert.equal(result.payload.underpaid, false)
  })

  it('should accept an upper-case hex signature', () => {
    const headers = headersFor(BODY, { 'x-liddie-sig': sign(BODY).toUpperCase() })
    assert.equal(verifyWebhook({ rawBody: BODY, headers, secret: SECRET, nowSeconds: NOW }).ok, true)
  })

  it('should reject a body modified after signing', () => {
    const tampered = BODY.replace('"underpaid":false', '"underpaid":true')
    const result = verifyWebhook({ rawBody: tampered, headers: headersFor(BODY), secret: SECRET, nowSeconds: NOW })
    assert.deepEqual(result, { ok: false, reason: 'signature mismatch' })
  })

  it('should reject a signature made with another secret', () => {
    const headers = headersFor(BODY, { 'x-liddie-sig': sign(BODY, NOW, 'b'.repeat(64)) })
    assert.equal(verifyWebhook({ rawBody: BODY, headers, secret: SECRET, nowSeconds: NOW }).ok, false)
  })

  it('should reject a replay outside the 300 second window', () => {
    const result = verifyWebhook({ rawBody: BODY, headers: headersFor(BODY), secret: SECRET, nowSeconds: NOW + 301 })
    assert.deepEqual(result, { ok: false, reason: 'timestamp outside tolerance' })
  })

  it('should reject a timestamp swapped without re-signing', () => {
    const headers = headersFor(BODY, { 'x-liddie-timestamp': String(NOW + 10) })
    assert.equal(verifyWebhook({ rawBody: BODY, headers, secret: SECRET, nowSeconds: NOW }).ok, false)
  })

  for (const [label, value] of [['missing', undefined], ['non-numeric', 'abc'], ['negative', '-5'], ['fractional', '1.5'], ['exponent', '1e9']]) {
    it(`should reject a ${label} timestamp`, () => {
      const headers = headersFor(BODY, { 'x-liddie-timestamp': value })
      assert.equal(verifyWebhook({ rawBody: BODY, headers, secret: SECRET, nowSeconds: NOW }).ok, false)
    })
  }

  for (const [label, value] of [['missing', undefined], ['short', 'abcd'], ['non-hex', 'z'.repeat(64)], ['too long', 'a'.repeat(66)]]) {
    it(`should reject a ${label} signature without throwing`, () => {
      const headers = headersFor(BODY, { 'x-liddie-sig': value })
      assert.equal(verifyWebhook({ rawBody: BODY, headers, secret: SECRET, nowSeconds: NOW }).ok, false)
    })
  }

  it('should reject a re-serialized body (raw bytes are required)', () => {
    const reserialized = JSON.stringify(JSON.parse(BODY), null, 2)
    assert.equal(verifyWebhook({ rawBody: reserialized, headers: headersFor(BODY), secret: SECRET, nowSeconds: NOW }).ok, false)
  })

  it('should read headers case-insensitively, including a Fetch API Headers object', () => {
    const upper = Object.fromEntries(Object.entries(headersFor(BODY)).map(([k, v]) => [k.toUpperCase(), v]))
    assert.equal(verifyWebhook({ rawBody: BODY, headers: upper, secret: SECRET, nowSeconds: NOW }).ok, true)
    assert.equal(verifyWebhook({ rawBody: BODY, headers: new Headers(headersFor(BODY)), secret: SECRET, nowSeconds: NOW }).ok, true)
  })

  it('should take the event from the signed body and reject a mismatching header', () => {
    const noHeader = { ...headersFor(BODY) }
    delete noHeader['x-liddie-event']
    assert.equal(verifyWebhook({ rawBody: BODY, headers: noHeader, secret: SECRET, nowSeconds: NOW }).event, 'payment.finished')
    const forged = headersFor(BODY, { 'x-liddie-event': 'payment.confirming' })
    assert.equal(verifyWebhook({ rawBody: BODY, headers: forged, secret: SECRET, nowSeconds: NOW }).ok, false)
  })

  it('should build the dedupe key from signed fields only', () => {
    const a = verifyWebhook({ rawBody: BODY, headers: headersFor(BODY), secret: SECRET, nowSeconds: NOW })
    const b = verifyWebhook({ rawBody: BODY, headers: headersFor(BODY, { 'x-liddie-delivery-id': 'attacker-fresh' }), secret: SECRET, nowSeconds: NOW })
    assert.equal(a.dedupeKey, b.dedupeKey)
    assert.notEqual(a.deliveryId, b.deliveryId)
  })

  it('should reject a signed body without event or paymentId', () => {
    const body = JSON.stringify({ event: 'payment.finished' })
    assert.equal(verifyWebhook({ rawBody: body, headers: headersFor(body, { 'x-liddie-sig': sign(body) }), secret: SECRET, nowSeconds: NOW }).ok, false)
  })

  it('should not throw on missing or odd header containers', () => {
    for (const headers of [null, undefined, 42, 'x', []]) {
      assert.equal(verifyWebhook({ rawBody: BODY, headers, secret: SECRET, nowSeconds: NOW }).ok, false)
    }
  })

  it('should reject when the secret is empty', () => {
    assert.equal(verifyWebhook({ rawBody: BODY, headers: headersFor(BODY), secret: '', nowSeconds: NOW }).ok, false)
  })

  it('should reject a parsed object instead of the raw body', () => {
    assert.equal(verifyWebhook({ rawBody: JSON.parse(BODY), headers: headersFor(BODY), secret: SECRET, nowSeconds: NOW }).ok, false)
  })

  it('should reject a signed body that is not a JSON object', () => {
    const body = '[1,2,3]'
    assert.equal(verifyWebhook({ rawBody: body, headers: headersFor(body, { 'x-liddie-sig': sign(body) }), secret: SECRET, nowSeconds: NOW }).ok, false)
  })
})

describe('reference vector', () => {
  it('should accept the delivery signed by the Liddie backend, byte for byte', async () => {
    const { readFile } = await import('node:fs/promises')
    const vector = JSON.parse(await readFile(new URL('./fixtures/reference-webhook.json', import.meta.url), 'utf8'))
    const headers = { 'x-liddie-sig': vector.signature, 'x-liddie-timestamp': vector.timestamp, 'x-liddie-delivery-id': 'ref:1' }
    const result = verifyWebhook({ rawBody: Buffer.from(vector.body, 'utf8'), headers, secret: vector.secret, nowSeconds: Number(vector.timestamp) })
    assert.equal(result.ok, true)
    assert.equal(result.payload.metadata.note, 'ünïcode ✓')
  })
})
