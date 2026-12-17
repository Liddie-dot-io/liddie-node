# Liddie for Node.js

Accept crypto payments in Node.js with the [Liddie](https://liddie.io) payment API. Bitcoin, Ethereum, USDT, USDC, Solana, Tron, XRP and more: 23 cryptocurrencies, one API call to create a payment, and a signed webhook when it is paid.

- No runtime dependencies (native `fetch` and `node:crypto`).
- Webhook verification that is constant-time, replay-protected and checked against the raw body.
- A safe fulfilment helper: never ships an order on the webhook alone, and never ships an underpaid one.
- Sandbox support, so you can simulate deposits without real funds.

Requires Node.js 22 or later. Tested on Node.js 22, 24 and 26.

## Install

```bash
npm install github:Liddie-dot-io/liddie-node
```

The package installs as `@liddie/sdk`, so the imports below work unchanged. It is not on the npm registry yet.

## Quickstart

```js
import { LiddieClient } from '@liddie/sdk'

const liddie = new LiddieClient({
  apiKey: process.env.LIDDIE_API_KEY, // lid_test_... in the sandbox, lid_live_... in production
  environment: 'sandbox',             // or 'production'
})

const payment = await liddie.createPayment({
  amount: 49.9,               // FIAT amount in your display currency (USD or EUR)
  currency: 'USDT_TRC20',     // omit to let the payer choose a coin
  merchantOrderId: 'order-1042',
  idempotencyKey: 'order-1042', // a retry never creates a second invoice
})

console.log(payment.checkoutUrl) // send the payer here
```

`amount` is always a fiat price. The response tells you the crypto quantity to pay (`payment.amount`, in `payment.currency`) and the unique `depositAddress` for this payment.

## Receive the webhook

Configure your webhook URL and copy the signing secret in the dashboard's Webhooks section. Then verify every delivery against the **raw** request body:

```js
import { verifyWebhook, decideFulfilment } from '@liddie/sdk'

const verified = verifyWebhook({ rawBody, headers: req.headers, secret: process.env.LIDDIE_WEBHOOK_SECRET })
if (!verified.ok) return reply(401)

// The webhook is a notification, not proof: read the payment back with your key.
const payment = await liddie.getPayment(verified.payload.paymentId)

switch (decideFulfilment(verified.payload, payment)) {
  case 'fulfil':    /* settled and fully paid: ship the order */ break
  case 'underpaid': /* money received but short: do not ship */ break
  case 'review':    /* repeat or wrong-currency deposit: credit it, have a person decide */ break
  case 'expired':   /* expired before it was fully paid; not final, a late deposit can still settle it */ break
  case 'cancelled': /* cancelled */ break
  default:          /* 'pending': not final yet, wait for the next delivery */
}
```

Deduplicate on `verified.dedupeKey`: it is built from signed fields (payment id, event and amount received), so a replay cannot dodge it, while `verified.deliveryId` is an unsigned header. Answer `2xx` only once your work is stored; any other answer makes Liddie retry.

Match orders by the `paymentId` you stored when you created the payment, not by `merchantOrderId`: a second deposit to a settled address creates a child payment that inherits the parent's `merchantOrderId` and metadata, and the helper sends it to `review`.

`fulfil` can come from more than one delivery of the same payment (a late `payment.confirming` retried after `payment.finished`, for example), so ship on the transition to paid, once per order: `UPDATE orders SET status = 'paid' WHERE id = ? AND status <> 'paid'` and act only when a row changed. When `payment.finished` arrives and the helper still says `pending`, answer non-2xx so Liddie retries: that event is sent once.

The helpers verify the merchant **webhook** (`x-liddie-sig`). The per-payment IPN callback (`ipnCallbackUrl`) uses a different signature scheme and is not verified by this library; point it elsewhere or leave it unset.

## Examples

| File | What it shows |
|------|---------------|
| [`examples/create-payment.js`](examples/create-payment.js) | Create a payment and print the checkout link |
| [`examples/webhook-server.js`](examples/webhook-server.js) | A complete webhook receiver: raw body, signature, dedupe, read-back, fulfilment |
| [`examples/sandbox-flow.js`](examples/sandbox-flow.js) | Create, simulate a deposit and poll until settled, end to end in the sandbox |

Run any of them with your sandbox key:

```bash
LIDDIE_API_KEY=lid_test_... node examples/sandbox-flow.js
```

## API

| Method | Endpoint | Key scope |
|--------|----------|-----------|
| `createPayment(input)` | `POST /api/v1/payments` | `payments:create` |
| `getPayment(id)` | `GET /api/v1/payments/:id` | `payments:read` |
| `listPayments(filters)` | `GET /api/v1/payments` | `payments:read` |
| `cancelPayment(id)` | `POST /api/v1/payments/:id/cancel` | `payments:cancel` |
| `simulatePayment(id, scenario)` | `POST /api/v1/sandbox/payments/:id/simulate` (sandbox only) | `payments:create` |

Errors are thrown as `LiddieError`, with `status` (HTTP), `code` (when the API sends one) and `message`. The client retries `429`, `502`, `503`, `504` and network errors on reads and on payment creation (which is idempotent), with backoff. Amounts are checked before any request: at most 12 integer digits, 8 decimals and 15 significant digits, so a float with arithmetic noise such as `0.1 + 0.2` is refused instead of silently rounded; round prices to cents first. It never follows redirects, so your key is only ever sent to Liddie.

Sandbox scenarios for `simulatePayment`: `paid`, `partial`, `underpaid`, `overpaid`, `expire`, `cancel`, `wrong_currency`, `repeat_deposit`, `aml_flag`.

Withdrawals, mass payouts and API key management are deliberately not available with an API key; they live in the dashboard, behind two-factor authentication.

## Environments

| Environment | API | Hosted checkout | Key prefix |
|-------------|-----|-----------------|------------|
| `sandbox` | `https://sandbox.liddie.io` | `https://sandbox.liddie.io` | `lid_test_` |
| `production` | `https://api.liddie.io` | `https://dash.liddie.io` | `lid_live_` |

## Tests

```bash
npm ci
npm run check   # lint (ESLint), typecheck (tsc on the .d.ts) and tests (node:test)
```

## Documentation

Full API reference: [docs.liddie.io](https://docs.liddie.io).

## Security

Report vulnerabilities to security@liddie.io. Please do not open a public issue. See [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
