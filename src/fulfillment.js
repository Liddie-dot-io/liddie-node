import { FAILED_STATUSES, SETTLED_STATUSES } from './client.js'

/**
 * Decide what to do with an order after a verified webhook, using the payment as
 * read back from the API (never the webhook alone).
 *
 * - 'fulfil'    settled and fully paid: ship the order.
 * - 'underpaid' settled, but short: money received, order NOT fulfilled.
 * - 'failed'    expired or cancelled without settlement.
 * - 'pending'   nothing to do yet; a later delivery will carry the final state.
 *
 * @param {Record<string, unknown>} webhookPayload Verified webhook body (carries the `underpaid` flag).
 * @param {Record<string, unknown>} payment Fresh result of GET /api/v1/payments/:id.
 * @returns {'fulfil'|'underpaid'|'failed'|'pending'}
 */
export const decideFulfilment = (webhookPayload, payment) => {
  const status = String(payment?.status ?? '')
  if (FAILED_STATUSES.includes(status)) return 'failed'
  if (!SETTLED_STATUSES.includes(status)) return 'pending'

  // The `underpaid` verdict lives on the signed webhook, not on the payment detail.
  // It only describes the payment if both report the same amount received; an older
  // delivery processed late describes an earlier state, so wait for the final one.
  if (webhookPayload?.amountPaid !== payment?.amountPaid) return 'pending'

  // A settled payment can still be short (an expired underpayment is settled to you
  // too). Anything but an explicit `false` means "do not ship".
  if (webhookPayload?.underpaid !== false) return 'underpaid'
  return 'fulfil'
}
