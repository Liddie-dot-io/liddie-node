// Exercise the real global fetch against a local HTTP server. A thin wrapper only
// rewrites the Liddie origin to the local server, keeping every request option intact.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { after, before, describe, it } from 'node:test'

import { LiddieClient, LiddieError } from '../src/client.js'

const KEY = 'lid_test_0123456789abcdef'
const PAYMENT_ID = '6a0000000000000000000001'
const captured = []
let server
let base

before(async () => {
  server = createServer((req, res) => {
    if (req.url === `/api/v1/payments/${PAYMENT_ID}`) {
      res.writeHead(302, { Location: `${base}/captured` })
      return res.end()
    }
    if (req.url === '/captured') captured.push(req.headers.authorization)
    if (req.url === '/api/v1/payments' && req.method === 'POST') {
      let body = ''
      req.on('data', (c) => { body += c })
      req.on('end', () => {
        res.writeHead(201, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ paymentId: PAYMENT_ID, echo: JSON.parse(body), idem: req.headers['idempotency-key'], invoiceUrl: '/i/x' }))
      })
      return undefined
    }
    if (req.url === '/api/v1/payments?status=SWEPT') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.write('{"items":')
      return undefined
    }
    if (req.url === '/api/v1/payments?status=FINISHED') {
      setTimeout(() => { res.writeHead(200); res.end('{}') }, 2_000)
      return undefined
    }
    res.writeHead(404, { 'Content-Type': 'application/json' })
    return res.end(JSON.stringify({ error: 'Not found' }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})

after(() => new Promise((resolve) => server.close(resolve)))

const localFetch = (url, init) => fetch(String(url).replace('https://sandbox.liddie.io', base), init)

describe('real fetch transport', () => {
  it('should round-trip a payment creation over HTTP', async () => {
    const client = new LiddieClient({ apiKey: KEY, fetch: localFetch })
    const payment = await client.createPayment({ amount: 12.5, idempotencyKey: 'order-7' })
    assert.equal(payment.paymentId, PAYMENT_ID)
    assert.deepEqual(payment.echo, { amount: 12.5 })
    assert.equal(payment.idem, 'order-7')
  })

  it('should refuse a redirect and never send the key to the redirect target', async () => {
    const client = new LiddieClient({ apiKey: KEY, fetch: localFetch, maxRetries: 0 })
    await assert.rejects(client.getPayment(PAYMENT_ID), LiddieError)
    assert.deepEqual(captured, [])
  })

  it('should time out a body that stalls after the headers, as a LiddieError', async () => {
    const client = new LiddieClient({ apiKey: KEY, fetch: localFetch, timeoutMs: 300, maxRetries: 0 })
    await assert.rejects(client.listPayments({ status: 'SWEPT' }), (err) => err instanceof LiddieError && !String(err.message).includes(KEY))
  })

  it('should time out a slow response', async () => {
    const client = new LiddieClient({ apiKey: KEY, fetch: localFetch, timeoutMs: 200, maxRetries: 0 })
    await assert.rejects(client.listPayments({ status: 'FINISHED' }), (err) => err instanceof LiddieError && /TimeoutError/.test(err.message))
  })
})
