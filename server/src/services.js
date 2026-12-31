const Stripe = require('stripe');
const { config } = require('./config');
const { heuristicRisk, riskLevel } = require('./utils');

// Stripe stays null until we have a real key. In production config.validate()
// has already made sure a key exists, so `stripe` is set there.
const stripe = config.stripeSecretKey ? new Stripe(config.stripeSecretKey) : null;

const stripeIsLive = () => Boolean(stripe);
const mockMode = () => !stripe && !config.isProd;

// Ask the ML service for a score. If it's down (deploying, crashed, whatever)
// we fall back to the little heuristic in utils instead of failing checkout.
async function scoreRisk(features) {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2500);
    const res = await fetch(`${config.mlServiceUrl}/score`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ features }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error(`ML service responded ${res.status}`);
    const data = await res.json();
    return {
      score: Number(data.risk_score),
      level: data.risk_level,
      source: data.source || 'ml',
      modelVersion: data.model_version || null,
      reasons: data.reasons || [],
    };
  } catch (err) {
    console.warn(`Risk scoring fell back to the heuristic (${err.message})`);
    const score = heuristicRisk(features);
    return { score: Number(score.toFixed(3)), level: riskLevel(score), source: 'heuristic-fallback', modelVersion: null, reasons: [] };
  }
}

async function createCheckoutSession({ transaction, items }) {
  if (!stripe) {
    // local development only — config.validate() blocks this path in production
    return { id: `cs_mock_${transaction._id}`, url: null, mock: true, paymentIntentId: null };
  }
  const session = await stripe.checkout.sessions.create({
    mode: 'payment',
    payment_method_types: ['card'],
    line_items: items.map((i) => ({
      quantity: i.qty || 1,
      price_data: {
        currency: config.stripeCurrency,
        unit_amount: Math.round(i.price * 100),
        product_data: { name: i.name },
      },
    })),
    success_url: `${config.clientUrl}/?payment=success&txn=${transaction._id}`,
    cancel_url: `${config.clientUrl}/?payment=cancelled&txn=${transaction._id}`,
    metadata: { transactionId: String(transaction._id) },
    payment_intent_data: { metadata: { transactionId: String(transaction._id) } },
  });
  return { id: session.id, url: session.url, mock: false, paymentIntentId: session.payment_intent };
}

async function createRefund(txn, amount) {
  const amountInCents = amount ? Math.round(amount * 100) : undefined;
  if (stripe && txn.stripePaymentIntentId) {
    const refund = await stripe.refunds.create({ payment_intent: txn.stripePaymentIntentId, amount: amountInCents });
    return { refundId: refund.id, amount: (refund.amount || 0) / 100, mock: false };
  }
  return { refundId: `re_mock_${Date.now()}`, amount: amount || txn.amount, mock: true };
}

module.exports = { stripe, stripeIsLive, mockMode, scoreRisk, createCheckoutSession, createRefund };
