import { randomUUID } from 'node:crypto'

/** Public API origins. The secret key prefix must match the environment. */
export const ENVIRONMENTS = Object.freeze({
  sandbox: Object.freeze({ apiBase: 'https://sandbox.liddie.io', checkoutBase: 'https://sandbox.liddie.io', keyPrefix: 'lid_test_' }),
  production: Object.freeze({ apiBase: 'https://api.liddie.io', checkoutBase: 'https://dash.liddie.io', keyPrefix: 'lid_live_' }),
})

/** Statuses after which the payment has been settled to the merchant balance. */
export const SETTLED_STATUSES = Object.freeze(['SWEPT', 'FINISHED'])

/**
 * Statuses without a settlement. EXPIRED is not final: a late deposit to the same
 * address can still be detected and settled.
 */
export const FAILED_STATUSES = Object.freeze(['EXPIRED', 'CANCELLED', 'FAILED'])

const PAYMENT_ID_RE = /^[0-9a-f]{24}$/i
const API_KEY_BODY_RE = /^[A-Za-z0-9_-]{8,256}$/
const AMOUNT_STRING_RE = /^\d{1,12}(\.\d{1,8})?$/
const MAX_FIAT_AMOUNT = 999_999_999_999
// A JSON number is a double: beyond 15 significant digits it no longer holds the exact decimal.
const MAX_SIGNIFICANT_DIGITS = 15
const MAX_RETRIES_LIMIT = 10
const PAYMENT_FIELDS = new Set([
  'currency', 'fiatCurrency', 'merchantOrderId', 'customerId', 'extraId', 'metadata',
  'invoiceCallbackUrl', 'invoiceCancelUrl', 'ipnCallbackUrl', 'expiresIn',
])
const IDEMPOTENCY_KEY_RE = /^[\x21-\x7e]{1,255}$/
const RETRYABLE_STATUS = new Set([429, 502, 503, 504])

export class LiddieError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, code?: string, body?: unknown, cause?: unknown }} [details]
   */
  constructor(message, details = {}) {
    super(message, details.cause === undefined ? undefined : { cause: details.cause })
    this.name = 'LiddieError'
    this.status = details.status
    this.code = details.code
    this.body = details.body
  }
}

/**
 * Minimal, dependency-free client for the Liddie merchant API.
 *
 * Security choices:
 * - The API key is only ever sent to the fixed Liddie origin of the chosen environment.
 * - Redirects are refused, so the Authorization header can never be forwarded elsewhere.
 * - Every request has a timeout.
 * - The key is never included in errors or logs.
 */
export class LiddieClient {
  #apiKey
  #env
  #timeoutMs
  #maxRetries
  #fetch

  /**
   * @param {object} options
   * @param {string} options.apiKey Secret key: lid_test_... (sandbox) or lid_live_... (production).
   * @param {'sandbox'|'production'} [options.environment] Defaults to 'sandbox'.
   * @param {number} [options.timeoutMs] Per-request timeout, default 15000.
   * @param {number} [options.maxRetries] Retries on 429/502/503/504 and network errors, default 2.
   * @param {typeof fetch} [options.fetch] Injectable fetch (tests).
   */
  constructor({ apiKey, environment = 'sandbox', timeoutMs = 15_000, maxRetries = 2, fetch: fetchImpl = globalThis.fetch } = {}) {
    const env = Object.hasOwn(ENVIRONMENTS, environment) ? ENVIRONMENTS[environment] : undefined
    if (!env) throw new LiddieError('Unknown environment (use "sandbox" or "production")')
    if (typeof apiKey !== 'string' || !apiKey.startsWith(env.keyPrefix)) {
      throw new LiddieError(`The ${environment} environment needs a secret key starting with ${env.keyPrefix}`)
    }
    // Secret keys are lid_test_ / lid_live_ followed by base64url characters. A strict
    // check keeps control characters (which would surface the key in transport errors) out.
    if (!API_KEY_BODY_RE.test(apiKey.slice(env.keyPrefix.length))) {
      throw new LiddieError('The API key is malformed (check for spaces or hidden characters)')
    }
    this.#apiKey = apiKey
    this.#env = env
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      throw new LiddieError('timeoutMs must be a positive, finite number of milliseconds')
    }
    if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > MAX_RETRIES_LIMIT) {
      throw new LiddieError(`maxRetries must be an integer from 0 to ${MAX_RETRIES_LIMIT}`)
    }
    this.#timeoutMs = timeoutMs
    this.#maxRetries = maxRetries
    this.#fetch = fetchImpl
  }

  /**
   * Create a payment. `amount` is a FIAT amount in your display currency (USD or EUR).
   * An Idempotency-Key is always sent; pass your own (for example the order id) so a
   * retry after a crash never creates a second invoice.
   *
   * @param {object} input
   * @param {number|string} input.amount Fiat amount, > 0: a number, or a plain decimal string
   *   such as "49.90" (up to 12 integer digits and 8 decimals).
   * @param {string} [input.currency] Ticker the payer pays in (BTC, USDT_TRC20...). Omit to let the payer choose.
   * @param {'USD'|'EUR'} [input.fiatCurrency] Safety check against your display currency.
   * @param {string} [input.merchantOrderId]
   * @param {string} [input.customerId]
   * @param {Record<string, unknown>} [input.metadata] Echoed in webhooks, max 8 KB.
   * @param {string} [input.invoiceCallbackUrl] HTTPS URL the payer returns to.
   * @param {string} [input.invoiceCancelUrl]
   * @param {string} [input.ipnCallbackUrl]
   * @param {number} [input.expiresIn] Seconds, 60 to 172800.
   * @param {string} [input.idempotencyKey]
   */
  async createPayment(input) {
    const { idempotencyKey: givenKey, amount, ...options } = input ?? {}
    const fiat = parseFiatAmount(amount)
    const idempotencyKey = givenKey ?? randomUUID()
    if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
      throw new LiddieError('idempotencyKey must be 1-255 printable ASCII characters without spaces')
    }
    // Unknown fields are rejected here: the API silently drops them, so a typo would
    // otherwise create a payment without the setting you meant to send.
    const body = { amount: fiat }
    for (const [field, value] of Object.entries(options)) {
      if (!PAYMENT_FIELDS.has(field)) throw new LiddieError(`Unknown payment field: ${field}`)
      if (value !== undefined && value !== null) body[field] = value
    }
    const payment = await this.#request('POST', '/api/v1/payments', {
      body,
      headers: { 'Idempotency-Key': idempotencyKey },
      retry: true,
    })
    return { ...payment, checkoutUrl: this.checkoutUrl(payment.invoiceUrl) }
  }

  /** Read one payment. This is the source of truth before fulfilling an order. */
  async getPayment(paymentId) {
    return this.#request('GET', `/api/v1/payments/${assertPaymentId(paymentId)}`, { retry: true })
  }

  /**
   * List payments. Response: { items, total }.
   * @param {{ status?: string, currency?: string, from?: string, to?: string, q?: string, page?: number, limit?: number, orderId?: string, excludeAbandoned?: boolean }} [filters]
   */
  async listPayments(filters = {}) {
    const query = new URLSearchParams()
    for (const [key, value] of Object.entries(filters)) {
      if (value !== undefined && value !== null && value !== '') query.set(key, String(value))
    }
    const suffix = query.size > 0 ? `?${query}` : ''
    return this.#request('GET', `/api/v1/payments${suffix}`, { retry: true })
  }

  /** Cancel a payment that has received nothing yet. */
  async cancelPayment(paymentId) {
    return this.#request('POST', `/api/v1/payments/${assertPaymentId(paymentId)}/cancel`, { body: {} })
  }

  /**
   * Sandbox only: simulate a deposit on one of your sandbox payments.
   * @param {string} paymentId
   * @param {'paid'|'partial'|'underpaid'|'overpaid'|'expire'|'cancel'|'wrong_currency'|'repeat_deposit'|'aml_flag'} scenario
   * @param {{ amount?: string, confirmations?: 'instant'|'stepped' }} [options]
   */
  async simulatePayment(paymentId, scenario, options = {}) {
    if (this.#env !== ENVIRONMENTS.sandbox) throw new LiddieError('simulatePayment is only available in the sandbox')
    const result = await this.#request('POST', `/api/v1/sandbox/payments/${assertPaymentId(paymentId)}/simulate`, {
      body: { scenario, ...options },
    })
    return result?.data ?? result
  }

  /** Turn the relative invoiceUrl returned by the API into the full hosted checkout link. */
  checkoutUrl(invoiceUrl) {
    // Only a same-origin path: "//host" and backslashes would resolve to another origin.
    if (typeof invoiceUrl !== 'string' || !/^\/(?![/\\])[^\\\s\p{Cc}]*$/u.test(invoiceUrl)) return undefined
    const url = new URL(invoiceUrl, this.#env.checkoutBase)
    return url.origin === new URL(this.#env.checkoutBase).origin ? url.toString() : undefined
  }

  async #request(method, path, { body, headers = {}, retry = false } = {}) {
    const url = new URL(path, this.#env.apiBase)
    const attempts = retry ? this.#maxRetries + 1 : 1
    let lastError
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0) await sleep(backoffMs(attempt))
      let response
      let parsed
      try {
        response = await this.#fetch(url, {
          method,
          redirect: 'error',
          signal: AbortSignal.timeout(this.#timeoutMs),
          headers: {
            Authorization: `Bearer ${this.#apiKey}`,
            Accept: 'application/json',
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
            ...headers,
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        })
        parsed = await readJson(response)
      } catch (err) {
        // Only the error name: transport messages can echo request details.
        lastError = new LiddieError(`Request to Liddie failed: ${err instanceof Error ? err.name : 'network error'}`)
        continue
      }
      if (response.ok) return parsed
      lastError = toError(response.status, parsed)
      if (!RETRYABLE_STATUS.has(response.status)) break
    }
    throw lastError
  }
}

/** Significant digits of a plain decimal string ("0012.50" has 3). */
const significantDigits = (decimal) => {
  const [integer, fraction = ''] = decimal.split('.')
  return `${integer}${fraction.replace(/0+$/, '')}`.replace(/^0+/, '').length
}

/**
 * Validate a fiat amount and return it as a number. Numbers are checked through their
 * shortest decimal form, strings must be plain decimals (no sign, exponent, hex,
 * separators or whitespace), and both are limited to 8 decimals and 15 significant
 * digits, so the amount sent is exactly the amount meant.
 */
const parseFiatAmount = (amount) => {
  const message = 'amount must be a positive fiat amount with at most 8 decimals and 15 significant digits, for example 49.90'
  let decimal
  if (typeof amount === 'string') decimal = amount
  else if (typeof amount === 'number' && Number.isFinite(amount)) decimal = String(amount)
  else throw new LiddieError(message)
  if (!AMOUNT_STRING_RE.test(decimal) || significantDigits(decimal) > MAX_SIGNIFICANT_DIGITS) {
    throw new LiddieError(message)
  }
  const value = Number(decimal)
  if (value <= 0 || value > MAX_FIAT_AMOUNT) throw new LiddieError(message)
  return value
}

/** Validate a payment id before it is placed in a URL path. */
export const assertPaymentId = (paymentId) => {
  if (typeof paymentId !== 'string' || !PAYMENT_ID_RE.test(paymentId)) {
    throw new LiddieError('paymentId must be a 24-character hexadecimal id')
  }
  return paymentId
}

const readJson = async (response) => {
  const text = await response.text()
  if (text === '') return null
  try {
    return JSON.parse(text)
  } catch {
    return { error: `Unexpected non-JSON response (HTTP ${response.status})` }
  }
}

// The API uses two error shapes: {"error":"message"} and {"ok":false,"error":{"code","message"}}.
const toError = (status, body) => {
  const err = body?.error
  if (err && typeof err === 'object') {
    return new LiddieError(String(err.message ?? `HTTP ${status}`), { status, code: err.code, body })
  }
  return new LiddieError(typeof err === 'string' ? err : `HTTP ${status}`, { status, body })
}

const backoffMs = (attempt) => Math.min(8_000, 500 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250)

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
