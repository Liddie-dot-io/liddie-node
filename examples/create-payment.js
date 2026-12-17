// Create a payment and print the hosted checkout link.
//
//   LIDDIE_API_KEY=lid_test_... node examples/create-payment.js
//
// Send the payer to `checkoutUrl`. Do NOT ship the order yet: wait for the signed
// webhook (see webhook-server.js), then confirm the payment with the API.

import { LiddieClient, LiddieError } from '../src/index.js'

const liddie = new LiddieClient({
  apiKey: process.env.LIDDIE_API_KEY,
  environment: process.env.LIDDIE_ENV ?? 'sandbox',
})

const orderId = `order-${Date.now()}`

try {
  const payment = await liddie.createPayment({
    amount: 49.9, // fiat, in your display currency (USD or EUR)
    currency: 'USDT_TRC20', // omit to let the payer pick a coin on the checkout
    merchantOrderId: orderId,
    metadata: { orderId, plan: 'pro-monthly' },
    invoiceCallbackUrl: 'https://example.com/thank-you', // must be a public HTTPS URL that resolves
    expiresIn: 3600,
    idempotencyKey: orderId, // a retry with the same order never creates a second invoice
  })

  console.log('Payment created')
  console.log('  id:          ', payment.paymentId)
  console.log('  status:      ', payment.status)
  console.log('  pay exactly: ', payment.amount, payment.currency)
  console.log('  to address:  ', payment.depositAddress)
  console.log('  checkout:    ', payment.checkoutUrl)
  // Store payment.paymentId on your order: webhooks are matched to orders by it.
} catch (err) {
  if (err instanceof LiddieError) {
    console.error(`Liddie error (${err.status ?? 'no status'}${err.code ? `, ${err.code}` : ''}): ${err.message}`)
    process.exitCode = 1
  } else {
    throw err
  }
}
