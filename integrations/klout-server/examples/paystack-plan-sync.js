'use strict';
/**
 * Paystack stays in CloutLabs (your MERN app). After a successful payment, tell the engine the creator is Pro,
 * and when the subscription ends or is cancelled, tell it they are back on the free plan.
 * The engine enforces the lock from this, so the creator cannot unlock by editing the front end.
 *
 * Call these from the place you already handle Paystack's "charge.success" / subscription events.
 * (Verify Paystack's x-paystack-signature header there, as you already do.)
 */
const DAY = 86_400_000;

async function onPaymentSucceeded(client, creatorId, { days = 30 } = {}) {
  return client.upsertCreator(String(creatorId), { plan: 'pro', plan_expires_at: new Date(Date.now() + days * DAY).toISOString() });
}

async function onSubscriptionEnded(client, creatorId) {
  return client.upsertCreator(String(creatorId), { plan: 'free', plan_expires_at: null });
}

module.exports = { onPaymentSucceeded, onSubscriptionEnded };
