const express = require('express');
const store = require('./store');
const svc = require('./services');

const router = express.Router();

async function handleEvent(event) {
  const obj = event.data && event.data.object ? event.data.object : {};
  const txnId = (obj.metadata && obj.metadata.transactionId) || null;
  let txn = null;
  if (txnId) txn = await store.getTransaction(txnId);
  if (!txn && obj.id) txn = await store.findByStripeSession(obj.id) || await store.findByStripeSession(obj.checkout_session || '');
  if (!txn) return { matched: false };
  const patch = {};
  switch (event.type) {
    case 'checkout.session.completed':
      patch.status = txn.status === 'requires_review' ? 'requires_review' : 'succeeded';
      patch.stripePaymentIntentId = obj.payment_intent || txn.stripePaymentIntentId;
      patch.stripeChargeId = (obj.payment_intent_data && obj.payment_intent_data.charge) || txn.stripeChargeId || null;
      break;
    case 'checkout.session.expired': patch.status = 'failed'; break;
    case 'payment_intent.succeeded':
      if (txn.status !== 'requires_review') patch.status = 'succeeded';
      patch.stripePaymentIntentId = obj.id; break;
    case 'payment_intent.payment_failed': patch.status = 'failed'; break;
    case 'charge.refunded':
      patch.status = 'refunded'; patch.refundedAmount = (obj.amount_refunded || 0) / 100; break;
    case 'charge.dispute.created': patch.status = 'flagged'; break;
    default: return { matched: true, ignored: event.type };
  }
  await store.updateTransaction(txn._id, patch);
  return { matched: true, status: patch.status };
}

// Mounted with express.raw() before express.json() in index.js — Stripe
// signs the raw payload, and re-serialised JSON won't verify.
router.post('/stripe', async (req, res) => {
  const sig = req.headers['stripe-signature'];
  const secret = process.env.STRIPE_WEBHOOK_SECRET;
  let event;
  if (svc.stripe && secret) {
    try { event = svc.stripe.webhooks.constructEvent(req.body, sig, secret); }
    catch (e) { console.error('Webhook signature verification failed:', e.message); return res.status(400).send('Invalid signature'); }
  } else {
    try { event = JSON.parse(req.body.toString()); }
    catch { return res.status(400).send('Invalid payload'); }
  }
  const result = await handleEvent(event).catch((e) => { console.error(e); return { error: e.message }; });
  res.json({ received: true, ...result });
});
module.exports = router;
