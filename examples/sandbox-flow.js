// End-to-end in the sandbox: create a payment, simulate the deposit, poll until settled.
//
//   LIDDIE_API_KEY=lid_test_... node examples/sandbox-flow.js
//
// The sandbox runs the production code over a simulated chain; nothing here moves real funds.

import { setTimeout as sleep } from 'node:timers/promises'

import { FAILED_STATUSES, LiddieClient, SETTLED_STATUSES } from '../src/index.js'

const liddie = new LiddieClient({ apiKey: process.env.LIDDIE_API_KEY, environment: 'sandbox' })

const payment = await liddie.createPayment({
  amount: 25,
  currency: 'USDT_TRC20',
  merchantOrderId: `sandbox-${Date.now()}`,
})
console.log(`Created ${payment.paymentId}: pay ${payment.amount} ${payment.currency}`)
console.log(`Checkout: ${payment.checkoutUrl}`)

const simulation = await liddie.simulatePayment(payment.paymentId, 'paid')
console.log(`Simulated deposit: ${simulation.status}`)

const deadline = Date.now() + 60_000
for (;;) {
  const current = await liddie.getPayment(payment.paymentId)
  console.log(`Status: ${current.status}`)
  if (SETTLED_STATUSES.includes(current.status)) {
    console.log(`Settled. Credited ${current.netAmount} ${current.currency} (basis: ${current.basis})`)
    break
  }
  if (FAILED_STATUSES.includes(current.status)) {
    console.log('Payment ended without settlement')
    break
  }
  if (Date.now() > deadline) {
    console.log('Still not settled after 60 s; check the dashboard')
    break
  }
  await sleep(3_000)
}
