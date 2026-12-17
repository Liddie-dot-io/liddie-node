import { SETTLED_STATUSES } from './client.js'

/** The event Liddie sends once a payment is settled to you. */
const FINAL_EVENT = 'payment.finished'

/**
 * @typedef {'fulfil'|'underpaid'|'review'|'expired'|'cancelled'|'pending'} Decision
 *
 * - 'fulfil'    settled and fully paid: ship the order.
 * - 'underpaid' settled, but short: money received, order NOT fulfilled.
 * - 'review'    money received outside the normal flow: a repeat deposit to an already
 *               settled address (a child payment) or an accepted wrong-currency deposit.
 *               Credit the customer and review by hand; never ship automatically.
 *               Also returned when the webhook does not describe the payment passed in,
 *               or when payment.finished reports another amount than the API.
 * - 'expired'   the invoice expired before it was fully paid. NOT final: a late deposit to the same
 *               address can still settle it, and a later delivery will say so.
 * - 'cancelled' cancelled before anything was paid.
 * - 'pending'   nothing to do yet; a later delivery carries the final state.
 */

/**
 * Decide what to do with an order after a verified webhook, using the payment as
 * read back from the API (never the webhook alone).
 *
 * @param {Record<string, unknown>} webhookPayload Verified webhook body (carries the `underpaid` flag).
 * @param {Record<string, unknown>} payment Fresh result of GET /api/v1/payments/:id.
 * @returns {Decision}
 */
export const decideFulfilment = (webhookPayload, payment) => {
  const status = typeof payment?.status === 'string' ? payment.status : ''
  if (status === 'EXPIRED') return 'expired'
  if (status === 'CANCELLED' || status === 'FAILED') return 'cancelled'
  if (!SETTLED_STATUSES.includes(status)) return 'pending'

  // The webhook must describe the payment that was read back.
  if (webhookPayload?.paymentId === undefined || webhookPayload.paymentId !== payment?._id) return 'review'

  // A repeat deposit (child payment) or an accepted wrong-currency deposit is money
  // received, but its amount was set to whatever arrived, so `underpaid` is always
  // false on it and says nothing about the original order.
  if (isOutOfBand(webhookPayload) || isOutOfBand(payment)) return 'review'

  // The `underpaid` verdict lives on the signed webhook, not on the payment detail.
  // It only describes the payment if both report the same amount received. An older
  // delivery processed late describes an earlier state, so wait for the final one; but
  // the final delivery itself is sent once, so a mismatch there needs a person.
  const paidInWebhook = webhookPayload?.amountPaid
  if (typeof paidInWebhook !== 'number' || !Number.isFinite(paidInWebhook) || paidInWebhook !== payment?.amountPaid) {
    return webhookPayload?.event === FINAL_EVENT ? 'review' : 'pending'
  }

  // A settled payment can still be short (an expired underpayment is settled to you
  // too). Anything but an explicit `false` means "do not ship".
  if (webhookPayload?.underpaid !== false) return 'underpaid'
  return 'fulfil'
}

const isOutOfBand = (body) =>
  body?.repeatDeposit === true ||
  (body?.parentPaymentId !== undefined && body?.parentPaymentId !== null) ||
  body?.crossChainProcessed === true
