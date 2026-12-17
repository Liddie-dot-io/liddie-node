import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { decideFulfilment } from '../src/fulfillment.js'

const PAYMENT_ID = '6a0000000000000000000001'
const settled = { _id: PAYMENT_ID, status: 'FINISHED', amount: 100, amountPaid: 100 }
const paidWebhook = { paymentId: PAYMENT_ID, underpaid: false, amountPaid: 100 }

describe('decideFulfilment', () => {
  it('should fulfil a settled payment the signed webhook reports as not underpaid', () => {
    assert.equal(decideFulfilment(paidWebhook, settled), 'fulfil')
    assert.equal(decideFulfilment(paidWebhook, { ...settled, status: 'SWEPT' }), 'fulfil')
  })

  it('should not ship a settled underpayment', () => {
    assert.equal(decideFulfilment({ ...paidWebhook, underpaid: true, amountPaid: 60 }, { ...settled, amountPaid: 60 }), 'underpaid')
  })

  it('should send a repeat deposit (child payment) to review, never fulfil', () => {
    const child = { ...settled, amount: 5, amountPaid: 5, parentPaymentId: '6a0000000000000000000001' }
    assert.equal(decideFulfilment({ ...paidWebhook, amountPaid: 5, repeatDeposit: true, parentPaymentId: child.parentPaymentId }, child), 'review')
    assert.equal(decideFulfilment({ ...paidWebhook, amountPaid: 5 }, child), 'review')
    assert.equal(decideFulfilment({ ...paidWebhook, amountPaid: 5, repeatDeposit: true }, { ...settled, amount: 5, amountPaid: 5 }), 'review')
  })

  it('should send a payment.finished whose amount differs from the API to review, since it is sent once', () => {
    assert.equal(decideFulfilment({ ...paidWebhook, event: 'payment.finished', amountPaid: 90 }, settled), 'review')
    assert.equal(decideFulfilment({ ...paidWebhook, event: 'payment.partially_paid', amountPaid: 90 }, settled), 'pending')
  })

  it('should send an accepted wrong-currency deposit to review', () => {
    assert.equal(decideFulfilment({ ...paidWebhook, crossChainProcessed: true }, settled), 'review')
    assert.equal(decideFulfilment(paidWebhook, { ...settled, crossChainProcessed: true }), 'review')
  })

  it('should send a webhook for another payment to review', () => {
    assert.equal(decideFulfilment({ ...paidWebhook, paymentId: '6a0000000000000000000002' }, settled), 'review')
    assert.equal(decideFulfilment({ underpaid: false, amountPaid: 100 }, settled), 'review')
  })

  it('should treat a missing or non-boolean underpaid flag as underpaid', () => {
    assert.equal(decideFulfilment({ paymentId: PAYMENT_ID, amountPaid: 100 }, settled), 'underpaid')
    assert.equal(decideFulfilment({ ...paidWebhook, underpaid: 'false' }, settled), 'underpaid')
    assert.equal(decideFulfilment({ ...paidWebhook, underpaid: 0 }, settled), 'underpaid')
  })

  it('should wait when the webhook describes an older amount than the payment now has', () => {
    assert.equal(decideFulfilment({ ...paidWebhook, amountPaid: 50 }, settled), 'pending')
  })

  it('should wait when amountPaid is missing or not a number on either side', () => {
    assert.equal(decideFulfilment({ paymentId: PAYMENT_ID, underpaid: false }, { _id: PAYMENT_ID, status: 'FINISHED' }), 'pending')
    assert.equal(decideFulfilment({ ...paidWebhook, amountPaid: '100' }, settled), 'pending')
    assert.equal(decideFulfilment({ ...paidWebhook, amountPaid: Number.NaN }, { ...settled, amountPaid: Number.NaN }), 'pending')
  })

  it('should never fulfil while the API says it is not settled', () => {
    for (const status of ['WAITING', 'CONFIRMING', 'CONFIRMED', 'PARTIALLY_PAID', 'SWEEP_QUEUED', 'SWEEPING', 'SENDING', '', 'finished', ' FINISHED', ['FINISHED'], null]) {
      assert.equal(decideFulfilment(paidWebhook, { ...settled, status }), 'pending', status)
    }
  })

  it('should distinguish an expired invoice (not final) from a cancelled one', () => {
    assert.equal(decideFulfilment(paidWebhook, { status: 'EXPIRED', amountPaid: 0 }), 'expired')
    assert.equal(decideFulfilment(paidWebhook, { status: 'CANCELLED', amountPaid: 0 }), 'cancelled')
    assert.equal(decideFulfilment(paidWebhook, { status: 'FAILED', amountPaid: 0 }), 'cancelled')
  })

  it('should be safe with missing inputs', () => {
    assert.equal(decideFulfilment(undefined, undefined), 'pending')
    assert.equal(decideFulfilment(null, settled), 'review')
  })
})
