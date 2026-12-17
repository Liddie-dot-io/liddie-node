import { createHmac, timingSafeEqual } from 'node:crypto'

/** Signatures older or newer than this many seconds are rejected (replay window). */
export const WEBHOOK_TOLERANCE_SECONDS = 300

const SIGNATURE_RE = /^[0-9a-f]{64}$/i
const TIMESTAMP_RE = /^\d{1,12}$/

/**
 * Verify a Liddie webhook.
 *
 * Liddie signs `HMAC-SHA256(secret, "<timestamp>.<rawBody>")` (hex) and sends it in
 * `x-liddie-sig`, with the Unix-seconds timestamp in `x-liddie-timestamp`.
 *
 * @param {object} input
 * @param {Buffer|string} input.rawBody The exact bytes received. Never a re-serialized JSON.
 * @param {Record<string, string|string[]|undefined>} input.headers Request headers (lower-case keys, as Node gives them).
 * @param {string} input.secret Your webhook signing secret (64 hex, shown once in the dashboard).
 * @param {number} [input.nowSeconds] Override the clock (tests).
 * @returns {{ ok: true, event: string, deliveryId: string, payload: Record<string, unknown> } | { ok: false, reason: string }}
 */
export const verifyWebhook = ({ rawBody, headers, secret, nowSeconds = Math.floor(Date.now() / 1000) }) => {
  if (typeof secret !== 'string' || secret.length === 0) return { ok: false, reason: 'missing secret' }
  const body = Buffer.isBuffer(rawBody) ? rawBody : typeof rawBody === 'string' ? Buffer.from(rawBody, 'utf8') : null
  if (!body) return { ok: false, reason: 'raw body required' }

  const timestamp = single(headers['x-liddie-timestamp'])
  const signature = single(headers['x-liddie-sig'])
  if (!timestamp || !TIMESTAMP_RE.test(timestamp)) return { ok: false, reason: 'missing or invalid timestamp' }
  if (Math.abs(nowSeconds - Number(timestamp)) > WEBHOOK_TOLERANCE_SECONDS) return { ok: false, reason: 'timestamp outside tolerance' }
  if (!signature || !SIGNATURE_RE.test(signature)) return { ok: false, reason: 'missing or malformed signature' }

  const expected = createHmac('sha256', secret).update(`${timestamp}.`).update(body).digest()
  if (!timingSafeEqual(expected, Buffer.from(signature, 'hex'))) return { ok: false, reason: 'signature mismatch' }

  let payload
  try {
    payload = JSON.parse(body.toString('utf8'))
  } catch {
    return { ok: false, reason: 'body is not JSON' }
  }
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, reason: 'body is not a JSON object' }

  return {
    ok: true,
    event: String(single(headers['x-liddie-event']) ?? payload.event ?? ''),
    deliveryId: String(single(headers['x-liddie-delivery-id']) ?? ''),
    payload,
  }
}

const single = (value) => (Array.isArray(value) ? value[0] : value)
