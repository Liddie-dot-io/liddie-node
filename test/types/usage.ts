// Compile-time check of the public type declarations (run with `npm run typecheck`).
import { LiddieClient, LiddieError, decideFulfilment, verifyWebhook } from '../../src/index.js'
import type { CreatedPayment, Payment } from '../../src/index.js'

const client = new LiddieClient({ apiKey: 'lid_test_0123456789abcdef', environment: 'sandbox' })

export const create = async (): Promise<CreatedPayment> =>
  client.createPayment({ amount: '49.90', currency: 'USDT_TRC20', merchantOrderId: 'SO-1', metadata: { cart: [1, 2] } })

export const handle = async (rawBody: Buffer, headers: Headers): Promise<string> => {
  const verified = verifyWebhook({ rawBody, headers, secret: 'secret' })
  if (!verified.ok) return verified.reason
  const payment: Payment = await client.getPayment(String(verified.payload.paymentId))
  const decision = decideFulfilment(verified.payload, payment)
  return decision satisfies 'fulfil' | 'underpaid' | 'review' | 'expired' | 'cancelled' | 'pending'
}

export const isLiddieError = (err: unknown): boolean => err instanceof LiddieError && typeof err.status === 'number'
