// Production-shaped webhook receiver with no framework.
//
//   LIDDIE_API_KEY=lid_test_... LIDDIE_WEBHOOK_SECRET=... node examples/webhook-server.js
//
// Flow for every delivery:
//   1. read the RAW body (size-capped) and verify the signature and timestamp;
//   2. skip deliveries already processed (dedupe on x-liddie-delivery-id);
//   3. read the payment back from the API: the webhook is a notification, not proof;
//   4. fulfil only a settled payment that is not underpaid;
//   5. answer 2xx only after the work is durably done, so Liddie retries on failure.

import { createServer } from 'node:http'

import { LiddieClient, decideFulfilment, verifyWebhook } from '../src/index.js'

const PORT = Number(process.env.PORT ?? 3000)
const MAX_BODY_BYTES = 1024 * 1024
const WEBHOOK_SECRET = process.env.LIDDIE_WEBHOOK_SECRET ?? ''

if (!WEBHOOK_SECRET) throw new Error('Set LIDDIE_WEBHOOK_SECRET')

const liddie = new LiddieClient({
  apiKey: process.env.LIDDIE_API_KEY,
  environment: process.env.LIDDIE_ENV ?? 'sandbox',
})

// Replace both stores with your database: a table with a UNIQUE constraint on
// delivery_id, and your orders table. In-memory state is lost on restart.
const processedDeliveries = new Set()
const inFlight = new Set()

const orders = {
  async markPaid(orderId, payment) {
    // Idempotent in your database: UPDATE orders SET status='paid' WHERE id=? AND status<>'paid'
    console.log(`Order ${orderId} paid: credited ${payment.netAmount} ${payment.currency}`)
  },
  async markUnderpaid(orderId, payment) {
    console.log(`Order ${orderId} underpaid: received ${payment.amountPaid} of ${payment.amount} ${payment.currency}. Do not ship.`)
  },
  async markFailed(orderId, payment) {
    console.log(`Order ${orderId} not paid: ${payment.status}`)
  },
}

const readRawBody = (req) => new Promise((resolve, reject) => {
  const chunks = []
  let size = 0
  req.on('data', (chunk) => {
    size += chunk.length
    if (size > MAX_BODY_BYTES) {
      reject(Object.assign(new Error('Body too large'), { statusCode: 413 }))
      req.destroy()
      return
    }
    chunks.push(chunk)
  })
  req.on('end', () => resolve(Buffer.concat(chunks)))
  req.on('error', reject)
})

const handleDelivery = async (deliveryId, payload) => {
  const paymentId = String(payload.paymentId ?? '')
  // Source of truth: the payment as Liddie reports it now, under YOUR API key
  // (a payment of another merchant answers 404).
  const payment = await liddie.getPayment(paymentId)
  // Use the order reference stored on the payment you just read back.
  const orderId = payment.merchantOrderId ?? payment.metadata?.orderId

  switch (decideFulfilment(payload, payment)) {
    case 'fulfil': await orders.markPaid(orderId, payment); break
    case 'underpaid': await orders.markUnderpaid(orderId, payment); break
    case 'failed': await orders.markFailed(orderId, payment); break
    default: console.log(`Delivery ${deliveryId}: payment ${paymentId} is ${payment.status}, nothing to do yet`)
  }
}

const server = createServer(async (req, res) => {
  const reply = (status, text) => {
    res.writeHead(status, { 'Content-Type': 'text/plain' })
    res.end(text)
  }
  if (req.method !== 'POST' || req.url !== '/webhooks/liddie') return reply(404, 'Not found')

  let rawBody
  try {
    rawBody = await readRawBody(req)
  } catch (err) {
    return reply(err.statusCode ?? 400, 'Bad request')
  }

  const verified = verifyWebhook({ rawBody, headers: req.headers, secret: WEBHOOK_SECRET })
  if (!verified.ok) {
    console.warn(`Rejected webhook: ${verified.reason}`)
    return reply(401, 'Invalid signature')
  }

  const { deliveryId, payload } = verified
  if (!deliveryId) return reply(400, 'Missing delivery id')
  if (processedDeliveries.has(deliveryId)) return reply(200, 'Already processed')
  if (inFlight.has(deliveryId)) return reply(409, 'Delivery in progress')

  inFlight.add(deliveryId)
  try {
    await handleDelivery(deliveryId, payload)
    processedDeliveries.add(deliveryId)
    return reply(200, 'OK')
  } catch (err) {
    // A non-2xx answer makes Liddie retry with backoff.
    console.error(`Delivery ${deliveryId} failed: ${err instanceof Error ? err.message : 'unknown error'}`)
    return reply(500, 'Retry later')
  } finally {
    inFlight.delete(deliveryId)
  }
})

server.listen(PORT, () => console.log(`Listening on http://localhost:${PORT}/webhooks/liddie`))
