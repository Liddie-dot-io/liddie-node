import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { LiddieClient, LiddieError } from '../src/client.js'

const KEY = 'lid_test_0123456789abcdef'
const PAYMENT_ID = '6a0000000000000000000001'

const jsonResponse = (status, body) => new Response(body === undefined ? '' : JSON.stringify(body), { status })

/** A fetch fake that records calls and answers from a queue. */
const fakeFetch = (...responses) => {
  const calls = []
  const impl = async (url, init) => {
    calls.push({ url: String(url), init })
    const next = responses.shift()
    if (next instanceof Error) throw next
    return next
  }
  return { impl, calls }
}

const client = (fetchImpl, extra = {}) => new LiddieClient({ apiKey: KEY, fetch: fetchImpl, maxRetries: 0, ...extra })

describe('LiddieClient construction', () => {
  it('should refuse a live key in the sandbox and a test key in production', () => {
    assert.throws(() => new LiddieClient({ apiKey: 'lid_live_0123456789abcdef' }), LiddieError)
    assert.throws(() => new LiddieClient({ apiKey: KEY, environment: 'production' }), LiddieError)
  })

  it('should refuse an unknown environment and a missing key', () => {
    assert.throws(() => new LiddieClient({ apiKey: KEY, environment: 'staging' }), LiddieError)
    assert.throws(() => new LiddieClient({}), LiddieError)
  })

  it('should refuse a key carrying a line break (header injection)', () => {
    assert.throws(() => new LiddieClient({ apiKey: `${KEY}\r\nX-Evil: 1` }), LiddieError)
  })

  it('should refuse keys with hidden characters before any request', () => {
    for (const bad of [`${KEY}\u0000`, `${KEY} `, `${KEY}\t`, 'lid_test_', 'lid_test_short', `${KEY}ü`]) {
      assert.throws(() => new LiddieClient({ apiKey: bad }), LiddieError, JSON.stringify(bad))
    }
  })

  it('should refuse a timeout or retry count that would disable a safeguard', () => {
    for (const extra of [{ maxRetries: Number.NaN }, { maxRetries: -1 }, { maxRetries: 1.5 }, { maxRetries: 11 }, { timeoutMs: 0 }, { timeoutMs: Number.POSITIVE_INFINITY }, { timeoutMs: '5000' }]) {
      assert.throws(() => new LiddieClient({ apiKey: KEY, ...extra }), LiddieError, JSON.stringify(extra))
    }
  })

  it('should not treat prototype keys as environments', () => {
    for (const environment of ['__proto__', 'constructor', 'toString']) {
      assert.throws(() => new LiddieClient({ apiKey: KEY, environment }), LiddieError)
    }
  })

  it('should never reveal the API key in error messages', () => {
    try {
      new LiddieClient({ apiKey: 'lid_live_supersecret' })
    } catch (err) {
      assert.ok(!String(err.message).includes('supersecret'))
    }
  })
})

describe('createPayment', () => {
  it('should POST to the sandbox origin with auth, idempotency and no redirects', async () => {
    const { impl, calls } = fakeFetch(jsonResponse(201, { paymentId: PAYMENT_ID, status: 'WAITING', amount: 25.1, invoiceUrl: '/i/abc123' }))
    const payment = await client(impl).createPayment({ amount: '25', currency: 'USDT_TRC20', idempotencyKey: 'order-1' })

    assert.equal(calls[0].url, 'https://sandbox.liddie.io/api/v1/payments')
    assert.equal(calls[0].init.method, 'POST')
    assert.equal(calls[0].init.redirect, 'error')
    assert.equal(calls[0].init.headers.Authorization, `Bearer ${KEY}`)
    assert.equal(calls[0].init.headers['Idempotency-Key'], 'order-1')
    assert.deepEqual(JSON.parse(calls[0].init.body), { currency: 'USDT_TRC20', amount: 25 })
    assert.equal(payment.checkoutUrl, 'https://sandbox.liddie.io/i/abc123')
  })

  it('should use the production API and checkout origins with a live key', async () => {
    const { impl, calls } = fakeFetch(jsonResponse(201, { paymentId: PAYMENT_ID, invoiceUrl: '/i/abc123' }))
    const payment = await new LiddieClient({ apiKey: 'lid_live_0123456789abcdef', environment: 'production', fetch: impl }).createPayment({ amount: 10 })
    assert.equal(calls[0].url, 'https://api.liddie.io/api/v1/payments')
    assert.equal(payment.checkoutUrl, 'https://dash.liddie.io/i/abc123')
  })

  it('should generate an idempotency key when none is given and reuse it on retry', async () => {
    const { impl, calls } = fakeFetch(jsonResponse(503, { ok: false, error: { code: 'SWEEP_COST_UNPRICED', message: 'retry' } }), jsonResponse(201, { paymentId: PAYMENT_ID }))
    await client(impl, { maxRetries: 1 }).createPayment({ amount: 10 })
    assert.equal(calls.length, 2)
    assert.match(calls[0].init.headers['Idempotency-Key'], /^[0-9a-f-]{36}$/)
    assert.equal(calls[0].init.headers['Idempotency-Key'], calls[1].init.headers['Idempotency-Key'])
  })

  for (const amount of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 'abc', undefined, null, true, '0x10', '0b11', '1e2', ' 5', '5 ', '5_000', '-5', '+5', '.5', '5.', '19.999999999', '1234567890123', 1e13, '0', '0.00', '99999999999.99999999', '123456789012.12345678', 49.123456789, 1e-7, 1e21, -0, 10n, 0.1 + 0.2]) {
    it(`should reject the invalid amount ${String(amount)} before any request`, async () => {
      const { impl, calls } = fakeFetch()
      await assert.rejects(client(impl).createPayment({ amount }), LiddieError)
      assert.equal(calls.length, 0)
    })
  }

  it('should accept numbers whose shortest decimal form is within the limits', async () => {
    const { impl, calls } = fakeFetch(jsonResponse(201, {}), jsonResponse(201, {}), jsonResponse(201, {}))
    await client(impl).createPayment({ amount: 49.9 })
    await client(impl).createPayment({ amount: 0.3 })
    await client(impl).createPayment({ amount: 123456789012.123 })
    assert.deepEqual(calls.map((c) => JSON.parse(c.init.body).amount), [49.9, 0.3, 123456789012.123])
  })

  it('should accept plain decimal strings exactly', async () => {
    const { impl, calls } = fakeFetch(jsonResponse(201, {}), jsonResponse(201, {}))
    await client(impl).createPayment({ amount: '49.90' })
    await client(impl).createPayment({ amount: '0.01' })
    assert.equal(JSON.parse(calls[0].init.body).amount, 49.9)
    assert.equal(JSON.parse(calls[1].init.body).amount, 0.01)
  })

  it('should treat a null idempotency key as absent and reject non-string keys', async () => {
    const { impl, calls } = fakeFetch(jsonResponse(201, {}), jsonResponse(201, {}))
    await client(impl).createPayment({ amount: 1, idempotencyKey: null })
    await client(impl).createPayment({ amount: 1, idempotencyKey: null })
    assert.notEqual(calls[0].init.headers['Idempotency-Key'], 'null')
    assert.notEqual(calls[0].init.headers['Idempotency-Key'], calls[1].init.headers['Idempotency-Key'])
    await assert.rejects(client(impl).createPayment({ amount: 1, idempotencyKey: 12345 }), LiddieError)
  })

  it('should reject unknown fields and drop null ones', async () => {
    const { impl, calls } = fakeFetch(jsonResponse(201, {}))
    await assert.rejects(client(impl).createPayment({ amount: 1, amoutn: 2 }), /Unknown payment field: amoutn/)
    await assert.rejects(client(impl).createPayment({ amount: 1, __proto__: { currency: 'BTC' }, constructor: 1 }), LiddieError)
    await client(impl).createPayment({ amount: 1, currency: null, metadata: { a: 1 } })
    assert.deepEqual(JSON.parse(calls[0].init.body), { amount: 1, metadata: { a: 1 } })
  })

  it('should reject an idempotency key with spaces', async () => {
    await assert.rejects(client(fakeFetch().impl).createPayment({ amount: 1, idempotencyKey: 'has space' }), LiddieError)
  })
})

describe('getPayment and friends', () => {
  it('should refuse a payment id that is not 24 hex characters (path injection)', async () => {
    const { impl, calls } = fakeFetch()
    for (const bad of ['../api-keys', `${PAYMENT_ID}/cancel`, '', 'x'.repeat(24), 42]) {
      await assert.rejects(client(impl).getPayment(bad), LiddieError)
    }
    assert.equal(calls.length, 0)
  })

  it('should map the legacy error shape', async () => {
    const { impl } = fakeFetch(jsonResponse(404, { error: 'Payment not found' }))
    await assert.rejects(client(impl).getPayment(PAYMENT_ID), (err) => err instanceof LiddieError && err.status === 404 && err.message === 'Payment not found')
  })

  it('should map the enveloped error shape with its code', async () => {
    const { impl } = fakeFetch(jsonResponse(409, { ok: false, error: { code: 'DISPLAY_CURRENCY_CHANGED', message: 'changed' } }))
    await assert.rejects(client(impl).createPayment({ amount: 1 }), (err) => err.status === 409 && err.code === 'DISPLAY_CURRENCY_CHANGED')
  })

  it('should not retry a 4xx', async () => {
    const { impl, calls } = fakeFetch(jsonResponse(400, { error: 'Payment creation failed' }), jsonResponse(201, {}))
    await assert.rejects(client(impl, { maxRetries: 2 }).createPayment({ amount: 1 }))
    assert.equal(calls.length, 1)
  })

  it('should wrap a network failure without leaking details of the key', async () => {
    const { impl } = fakeFetch(new TypeError('fetch failed'))
    await assert.rejects(client(impl).getPayment(PAYMENT_ID), (err) => err instanceof LiddieError && !err.message.includes(KEY))
  })

  it('should not retry a cancel (non-idempotent)', async () => {
    const { impl, calls } = fakeFetch(jsonResponse(503, {}), jsonResponse(200, { success: true }))
    await assert.rejects(client(impl, { maxRetries: 2 }).cancelPayment(PAYMENT_ID))
    assert.equal(calls.length, 1)
  })

  it('should encode list filters as query parameters', async () => {
    const { impl, calls } = fakeFetch(jsonResponse(200, { items: [], total: 0 }))
    await client(impl).listPayments({ status: 'FINISHED', q: 'order&x=1', limit: 10, currency: undefined })
    const url = new URL(calls[0].url)
    assert.equal(url.pathname, '/api/v1/payments')
    assert.equal(url.searchParams.get('q'), 'order&x=1')
    assert.equal(url.searchParams.get('status'), 'FINISHED')
    assert.equal(url.searchParams.has('currency'), false)
  })

  it('should refuse sandbox simulation with a production client', async () => {
    const live = new LiddieClient({ apiKey: 'lid_live_0123456789abcdef', environment: 'production', fetch: fakeFetch().impl })
    await assert.rejects(live.simulatePayment(PAYMENT_ID, 'paid'), LiddieError)
  })

  it('should only build checkout links from relative paths', () => {
    const c = client(fakeFetch().impl)
    assert.equal(c.checkoutUrl('/i/abc123'), 'https://sandbox.liddie.io/i/abc123')
    for (const hostile of ['https://evil.example/i/x', '//evil.example/i/x', '/\\evil.example/i/x', 'i/x', '', undefined, '/i/x\n', '/i/ x']) {
      assert.equal(c.checkoutUrl(hostile), undefined, `accepted ${String(hostile)}`)
    }
  })
})
