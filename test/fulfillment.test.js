import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { decideFulfilment } from '../src/fulfillment.js'

const settled = { status: 'FINISHED', amount: 100, amountPaid: 100 }

describe('decideFulfilment', () => {
  it('should fulfil a settled payment the signed webhook reports as not underpaid', () => {
    assert.equal(decideFulfilment({ underpaid: false, amountPaid: 100 }, settled), 'fulfil')
    assert.equal(decideFulfilment({ underpaid: false, amountPaid: 100 }, { ...settled, status: 'SWEPT' }), 'fulfil')
  })

  it('should not ship a settled underpayment', () => {
    assert.equal(decideFulfilment({ underpaid: true, amountPaid: 60 }, { ...settled, amountPaid: 60 }), 'underpaid')
  })

  it('should treat a missing or non-boolean underpaid flag as underpaid', () => {
    assert.equal(decideFulfilment({ amountPaid: 100 }, settled), 'underpaid')
    assert.equal(decideFulfilment({ underpaid: 'false', amountPaid: 100 }, settled), 'underpaid')
    assert.equal(decideFulfilment({ underpaid: 0, amountPaid: 100 }, settled), 'underpaid')
  })

  it('should wait when the webhook describes an older amount than the payment now has', () => {
    assert.equal(decideFulfilment({ underpaid: false, amountPaid: 50 }, settled), 'pending')
  })

  it('should never fulfil from the webhook alone while the API says it is not settled', () => {
    for (const status of ['WAITING', 'CONFIRMING', 'CONFIRMED', 'PARTIALLY_PAID', 'SWEEP_QUEUED', 'SWEEPING', 'SENDING', '']) {
      assert.equal(decideFulfilment({ underpaid: false, amountPaid: 100 }, { ...settled, status }), 'pending', status)
    }
  })

  it('should report expired, cancelled and failed payments as failed', () => {
    for (const status of ['EXPIRED', 'CANCELLED', 'FAILED']) {
      assert.equal(decideFulfilment({ underpaid: false, amountPaid: 0 }, { ...settled, status, amountPaid: 0 }), 'failed')
    }
  })

  it('should be safe with missing inputs', () => {
    assert.equal(decideFulfilment(undefined, undefined), 'pending')
    assert.equal(decideFulfilment(null, settled), 'pending')
  })
})
