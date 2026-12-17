// Production-shaped webhook receiver with no framework.
//
//   LIDDIE_API_KEY=lid_test_... LIDDIE_WEBHOOK_SECRET=... node examples/webhook-server.js
//
// Flow for every delivery:
//   1. read the RAW body (size-capped) and verify the signature and timestamp;
//   2. skip deliveries already processed (dedupe on the signed dedupeKey);
//   3. read the payment back from the API: the webhook is a notification, not proof;
//   4. fulfil only a settled payment that is not underpaid, once per order; send repeat
//      and wrong-currency deposits to review;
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

// Replace both stores with your database. In-memory state is lost on restart.
//
// Deliveries: a table with a PRIMARY KEY on dedupe_key. Insert the key FIRST, in the same
// transaction as the order update, and commit only when the work is done: a concurrent
// duplicate then blocks on (or fails at) the key instead of running twice, and a failure
// rolls the key back so Liddie's retry is processed.
const processedDeliveries = new Set()
const inFlight = new Set()

// Orders are matched by the paymentId you stored when you created the payment, never by
// merchantOrderId: a repeat deposit creates a child payment that inherits the parent's
// merchantOrderId and metadata.
const paidOrders = new Set()
const orders = {
  async findByPaymentId(paymentId) {
    // SELECT id FROM orders WHERE liddie_payment_id = ?
    return { id: `order-for-${paymentId}` }
  },
  // Several deliveries of one payment can each say "fulfil" (a late payment.confirming
  // retried after payment.finished, for example). Ship only on the transition to paid:
  // UPDATE orders SET status='paid' WHERE id=? AND status<>'paid', then check the row count.
  async markPaid(order, payment) {
    if (paidOrders.has(order.id)) return
    paidOrders.add(order.id)
    console.log(`Order ${order.id} paid: credited ${payment.netAmount} ${payment.currency}. Ship it now.`)
  },
  async markUnderpaid(order, payment) {
    console.log(`Order ${order.id} underpaid: received ${payment.amountPaid} of ${payment.amount} ${payment.currency}. Do not ship.`)
  },
  async flagForReview(paymentId, payment) {
    console.log(`Payment ${paymentId} needs review (repeat or wrong-currency deposit, or an amount mismatch: ${payment.amountPaid} ${payment.currency}). Do not ship automatically.`)
  },
  async markExpired(order) {
    console.log(`Order ${order.id} expired before it was fully paid. Keep it reopenable: a late deposit can still settle it.`)
  },
  async markCancelled(order) {
    console.log(`Order ${order.id} cancelled`)
  },
}

// Thrown when a delivery should be retried later rather than recorded.
class RetryLater extends Error {}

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

/** @returns {Promise<boolean>} true when the delivery is done and its key may be recorded. */
const handleDelivery = async (deliveryId, payload) => {
  const paymentId = String(payload.paymentId ?? '')
  // Source of truth: the payment as Liddie reports it now, under YOUR API key
  // (a payment of another merchant answers 404).
  const payment = await liddie.getPayment(paymentId)
  const decision = decideFulfilment(payload, payment)

  if (decision === 'pending') {
    // payment.finished is sent once: if the API does not show it settled yet, ask Liddie
    // to retry instead of dropping it. Earlier events are informational; keep the key
    // unrecorded so a replay from the dashboard is processed again.
    if (payload.event === 'payment.finished') throw new RetryLater(`payment ${paymentId} is ${payment.status}`)
    console.log(`Delivery ${deliveryId}: payment ${paymentId} is ${payment.status}, nothing to do yet`)
    return false
  }
  // Repeat and wrong-currency deposits go to a person, whatever order they point at.
  if (decision === 'review') {
    await orders.flagForReview(paymentId, payment)
    return true
  }

  const order = await orders.findByPaymentId(paymentId)
  if (!order) {
    console.warn(`Delivery ${deliveryId}: no order for payment ${paymentId}; review it by hand`)
    return true
  }
  switch (decision) {
    case 'fulfil': await orders.markPaid(order, payment); break
    case 'underpaid': await orders.markUnderpaid(order, payment); break
    case 'expired': await orders.markExpired(order); break
    default: await orders.markCancelled(order)
  }
  return true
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

  // Dedupe on the key built from signed fields; the delivery-id header is not signed.
  const { dedupeKey: deliveryId, payload } = verified
  if (processedDeliveries.has(deliveryId)) return reply(200, 'Already processed')
  if (inFlight.has(deliveryId)) return reply(409, 'Delivery in progress')

  inFlight.add(deliveryId)
  try {
    if (await handleDelivery(deliveryId, payload)) processedDeliveries.add(deliveryId)
    return reply(200, 'OK')
  } catch (err) {
    // A non-2xx answer makes Liddie retry with backoff.
    console.error(`Delivery ${deliveryId} failed: ${err instanceof Error ? err.message : 'unknown error'}`)
    return reply(500, 'Retry later')
  } finally {
    inFlight.delete(deliveryId)
  }
})

// Drop slow or stalled clients instead of holding a connection per byte.
server.requestTimeout = 15_000
server.headersTimeout = 10_000

server.listen(PORT, () => console.log(`Listening on http://localhost:${PORT}/webhooks/liddie`))
