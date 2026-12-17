export type Environment = 'sandbox' | 'production'

export type PaymentStatus =
  | 'AWAITING_CURRENCY' | 'WAITING' | 'CONFIRMING' | 'CONFIRMED' | 'PARTIALLY_PAID'
  | 'SENDING' | 'SWEEP_QUEUED' | 'SWEEPING' | 'SWEPT' | 'FINISHED'
  | 'EXPIRED' | 'CANCELLED' | 'FAILED'

export type WebhookEvent =
  | 'payment.confirming' | 'payment.partially_paid' | 'payment.confirmed' | 'payment.finished'
  | 'payment.expired' | 'payment.cancelled' | 'payment.failed'
  | 'payment.cross_chain_processed' | 'payment.repeat_deposit_processed'

export interface ClientOptions {
  apiKey: string
  environment?: Environment
  timeoutMs?: number
  maxRetries?: number
  fetch?: typeof fetch
}

export interface CreatePaymentInput {
  /** Fiat amount in your display currency (USD or EUR), e.g. 49.9 or "49.90". Not a crypto amount. */
  amount: number | string
  currency?: string
  fiatCurrency?: 'USD' | 'EUR'
  merchantOrderId?: string
  customerId?: string
  extraId?: string
  /** Any JSON value up to 8 KB, echoed verbatim in webhooks. */
  metadata?: unknown
  invoiceCallbackUrl?: string
  invoiceCancelUrl?: string
  ipnCallbackUrl?: string
  expiresIn?: number
  idempotencyKey?: string
}

export interface CreatedPayment {
  paymentId: string
  status: PaymentStatus
  /** Crypto quantity to pay (or the fiat amount while AWAITING_CURRENCY). */
  amount: number
  invoiceUrl: string
  /** Full hosted checkout link, built from invoiceUrl. */
  checkoutUrl?: string
  currency?: string
  depositAddress?: string
  feeAmount?: number
  netAmount?: number
  expiresAt?: string
  quoteExpiresAt?: string
}

export interface Payment {
  _id: string
  status: PaymentStatus
  currency?: string
  amount: number
  amountPaid?: number
  underpaidAmount?: number
  overpaidAmount?: number
  feeAmount?: number
  netAmount?: number
  basis?: 'quote' | 'settled'
  fiatAmount?: number
  fiatCurrency?: 'USD' | 'EUR'
  publicKey?: string
  txIds?: string[]
  confirmations?: number
  merchantOrderId?: string | null
  customerId?: string | null
  extraId?: string | null
  metadata?: unknown
  parentPaymentId?: string
  repeatDepositChildIds?: string[]
  crossChainProcessed?: boolean
  invoiceUrl?: string
  createdAt?: string
  expiresAt?: string
  [field: string]: unknown
}

export interface PaymentList {
  items: Payment[]
  total: number
}

export interface ListPaymentsFilters {
  status?: PaymentStatus
  currency?: string
  from?: string
  to?: string
  q?: string
  page?: number
  limit?: number
  /** Matches metadata.custom.orderId, not merchantOrderId. */
  orderId?: string
  excludeAbandoned?: boolean
}

export type SimulationScenario =
  | 'paid' | 'partial' | 'underpaid' | 'overpaid' | 'expire' | 'cancel'
  | 'wrong_currency' | 'repeat_deposit' | 'aml_flag'

export declare const ENVIRONMENTS: Readonly<Record<Environment, Readonly<{ apiBase: string; checkoutBase: string; keyPrefix: string }>>>
export declare const SETTLED_STATUSES: readonly PaymentStatus[]
export declare const FAILED_STATUSES: readonly PaymentStatus[]
export declare const WEBHOOK_TOLERANCE_SECONDS: number

export declare class LiddieError extends Error {
  readonly status?: number
  readonly code?: string
  readonly body?: unknown
}

export declare class LiddieClient {
  constructor(options: ClientOptions)
  createPayment(input: CreatePaymentInput): Promise<CreatedPayment>
  getPayment(paymentId: string): Promise<Payment>
  listPayments(filters?: ListPaymentsFilters): Promise<PaymentList>
  cancelPayment(paymentId: string): Promise<{ success: boolean }>
  simulatePayment(
    paymentId: string,
    scenario: SimulationScenario,
    options?: { amount?: string; confirmations?: 'instant' | 'stepped' },
  ): Promise<Record<string, unknown>>
  checkoutUrl(invoiceUrl: string): string | undefined
}

export declare function assertPaymentId(paymentId: unknown): string

export type VerifiedWebhook =
  | {
      ok: true
      /** Event name, from the signed body. */
      event: WebhookEvent | string
      /** The x-liddie-delivery-id header. NOT covered by the signature. */
      deliveryId: string
      /** Deduplication key built only from signed fields (paymentId, event, amountPaid). */
      dedupeKey: string
      payload: Record<string, unknown>
    }
  | { ok: false; reason: string }

export declare function verifyWebhook(input: {
  rawBody: Buffer | string
  headers: Record<string, string | string[] | undefined> | Headers
  secret: string
  nowSeconds?: number
}): VerifiedWebhook

export declare function decideFulfilment(
  webhookPayload: Record<string, unknown>,
  payment: Payment,
): 'fulfil' | 'underpaid' | 'review' | 'expired' | 'cancelled' | 'pending'
