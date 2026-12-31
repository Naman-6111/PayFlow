const express = require('express');
const {
  auth, adminOnly, hashPassword, passwordMatches, signToken, wrap,
  check, validEmail, isIntInRange, buildFeatures,
} = require('./utils');
const { config } = require('./config');
const svc = require('./services');
const store = require('./store');

const api = express.Router();

// keep passwords out of anything we send back to the client
const publicUser = (u) => ({ id: u._id, _id: u._id, name: u.name, email: u.email, role: u.role });

api.get('/health', (req, res) => {
  res.json({
    ok: true,
    service: 'payflow-api',
    environment: config.isProd ? 'production' : 'development',
    stripe: svc.stripeIsLive() ? 'configured' : 'mock',
    store: store.usingMongo ? 'mongodb' : 'in-memory',
    time: new Date().toISOString(),
  });
});

// ---------- accounts ----------

api.post('/auth/register', wrap(async (req, res) => {
  const { name, email, password } = req.body || {};
  check(typeof name === 'string' && name.trim().length >= 2, 'Please tell us your name.');
  check(validEmail(email), 'That email address does not look right.');
  check(typeof password === 'string' && password.length >= 8, 'Please choose a password with at least 8 characters.');

  if (await store.findUserByEmail(email)) {
    return res.status(409).json({ error: 'An account with that email already exists. Try logging in.' });
  }
  const user = await store.createUser({
    name: name.trim(),
    email: String(email).toLowerCase(),
    passwordHash: hashPassword(password),
    role: 'user',
  });
  res.status(201).json({ token: signToken(user), user: publicUser(user) });
}));

api.post('/auth/login', wrap(async (req, res) => {
  const { email, password } = req.body || {};
  check(validEmail(email), 'Enter the email you signed up with.');
  check(typeof password === 'string' && password.length > 0, 'Enter your password.');

  const user = await store.findUserByEmail(email);
  // same message either way, so we don't reveal which emails exist
  if (!user || !passwordMatches(password, user.passwordHash)) {
    return res.status(401).json({ error: 'Email or password is not correct.' });
  }
  res.json({ token: signToken(user), user: publicUser(user) });
}));

api.get('/auth/me', auth, wrap(async (req, res) => {
  const user = await store.findUserById(req.user.id);
  res.json({ user: user ? publicUser(user) : null });
}));

// ---------- products ----------

api.get('/products', wrap(async (req, res) => {
  res.json({ products: await store.listProducts() });
}));

api.post('/products', auth, adminOnly, wrap(async (req, res) => {
  const { name, price } = req.body || {};
  check(typeof name === 'string' && name.trim().length > 0, 'Give the product a name.');
  check(Number(price) > 0, 'The price needs to be more than zero.');
  const product = await store.createProduct({
    name: name.trim(),
    description: String(req.body.description || ''),
    price: Number(price),
    category: String(req.body.category || 'General'),
    image: String(req.body.image || ''),
    stock: isIntInRange(req.body.stock ?? 100, 0, 100000) ? Number(req.body.stock ?? 100) : 100,
  });
  res.status(201).json({ product });
}));

// ---------- fraud risk ----------

// Lets the checkout page show "here's your risk score" before paying.
api.post('/risk/score', auth, wrap(async (req, res) => {
  const amount = Number(req.body.amount || 0);
  check(amount > 0 && amount <= 1_000_000, 'Enter an amount to check.');
  const ctx = await store.userRiskContext(req.user.email);
  const features = buildFeatures({ amount, items: req.body.items || [], ctx, client: req.body.client || {} });
  const risk = await svc.scoreRisk(features);
  res.json({ risk_score: risk.score, risk_level: risk.level, source: risk.source, reasons: risk.reasons, features });
}));

// ---------- payments ----------

api.post('/payments/create-checkout', auth, wrap(async (req, res) => {
  const idempotencyKey = req.headers['idempotency-key'] || req.body.idempotencyKey || null;

  // A retried request (double click, flaky network) gets the original
  // transaction back instead of creating a second charge.
  if (idempotencyKey) {
    const existing = await store.findByIdempotencyKey(idempotencyKey);
    if (existing) return res.json({ transaction: existing, idempotentReplay: true, checkoutUrl: existing.checkoutUrl || null });
  }

  check(Array.isArray(req.body.items) && req.body.items.length > 0, 'Your cart is empty.');
  check(req.body.items.length <= 50, 'That cart has a lot in it — split it into smaller orders, please.');

  const catalogue = await store.listProducts();
  const items = [];
  for (const line of req.body.items) {
    check(isIntInRange(line.qty ?? 1, 1, 99), 'Quantities have to be between 1 and 99.');
    // price always comes from our catalogue, never from the request body
    const product = catalogue.find((p) => String(p._id) === String(line.productId));
    check(product, 'One of the items in your cart is no longer available.');
    items.push({ product: String(product._id), name: product.name, qty: Number(line.qty ?? 1), price: Number(product.price) });
  }

  const amount = Number(items.reduce((sum, i) => sum + i.price * i.qty, 0).toFixed(2));
  check(amount > 0, 'Something is off with the cart total.');

  // Score first, charge second. High risk never reaches Stripe.
  const ctx = await store.userRiskContext(req.user.email);
  const features = buildFeatures({ amount, items, ctx, client: req.body.client || {} });
  const risk = await svc.scoreRisk(features);

  const needsReview = risk.score >= config.riskReviewAt;
  const status = risk.score >= config.riskBlockAt ? 'flagged' : needsReview ? 'requires_review' : 'pending';

  const txn = await store.createTransaction({
    userEmail: req.user.email,
    items, amount, currency: config.stripeCurrency, status, idempotencyKey,
    riskScore: risk.score, riskLevel: risk.level, riskReasons: risk.reasons,
    riskFeatures: features, riskModelVersion: risk.modelVersion,
    reviewStatus: needsReview ? 'pending' : 'none',
    metadata: { riskSource: risk.source },
  });

  if (status === 'flagged') {
    return res.status(403).json({
      error: 'We flagged this payment as high risk and blocked it before charging you. If that was you, contact support and we will sort it out.',
      transaction: txn, risk,
    });
  }

  const session = await svc.createCheckoutSession({ transaction: txn, items });
  const saved = await store.updateTransaction(txn._id, {
    stripeSessionId: session.id,
    stripePaymentIntentId: session.paymentIntentId,
  });
  res.json({ transaction: saved, checkoutUrl: session.url, mock: session.mock, mockSessionId: session.mock ? session.id : null, risk });
}));

// Local development only: pretends a Stripe webhook arrived so the mock
// checkout flow can complete. Doesn't exist in production.
api.post('/payments/mock-confirm/:id', auth, wrap(async (req, res) => {
  if (!svc.mockMode()) {
    return res.status(400).json({ error: 'Mock confirmation is only available in local development.' });
  }
  const txn = await store.getTransaction(req.params.id);
  check(txn, 'Transaction not found.');
  check(txn.userEmail === req.user.email || req.user.role === 'admin', 'That transaction is not yours.');

  const updated = await store.updateTransaction(txn._id, {
    status: req.body.outcome === 'failed' ? 'failed'
      : txn.status === 'requires_review' ? 'requires_review' : 'succeeded',
    stripePaymentIntentId: txn.stripePaymentIntentId || `pi_mock_${txn._id}`,
  });
  res.json({ transaction: updated });
}));

// ---------- transactions & refunds ----------

api.get('/transactions', auth, wrap(async (req, res) => {
  const filter = req.user.role === 'admin' ? {} : { userEmail: req.user.email };
  if (req.query.status) filter.status = String(req.query.status);
  res.json({ transactions: await store.listTransactions(filter, 200) });
}));

api.get('/transactions/:id', auth, wrap(async (req, res) => {
  const txn = await store.getTransaction(req.params.id);
  check(txn, 'Transaction not found.');
  check(txn.userEmail === req.user.email || req.user.role === 'admin', 'That transaction is not yours.');
  res.json({ transaction: txn });
}));

api.post('/transactions/:id/refund', auth, wrap(async (req, res) => {
  const txn = await store.getTransaction(req.params.id);
  check(txn, 'Transaction not found.');
  check(txn.userEmail === req.user.email || req.user.role === 'admin', 'That transaction is not yours.');
  check(['succeeded', 'partially_refunded'].includes(txn.status), 'Only a completed payment can be refunded.');

  const stillRefundable = Number((txn.amount - (txn.refundedAmount || 0)).toFixed(2));
  const amount = req.body.amount ? Number(req.body.amount) : stillRefundable;
  check(amount > 0 && amount <= stillRefundable, `You can refund up to ${stillRefundable.toFixed(2)} on this payment.`);

  const refund = await svc.createRefund(txn, amount);
  const refundedAmount = Number(((txn.refundedAmount || 0) + refund.amount).toFixed(2));
  const updated = await store.updateTransaction(txn._id, {
    refundedAmount,
    status: refundedAmount >= txn.amount ? 'refunded' : 'partially_refunded',
    metadata: { ...(txn.metadata || {}), lastRefund: refund },
  });
  res.json({ transaction: updated, refund });
}));

// ---------- admin ----------

api.get('/admin/stats', auth, adminOnly, wrap(async (req, res) => {
  res.json({ stats: await store.stats() });
}));

api.get('/admin/review-queue', auth, adminOnly, wrap(async (req, res) => {
  const all = await store.listTransactions({}, 500);
  const queue = all.filter((t) => t.reviewStatus === 'pending' || ['flagged', 'requires_review'].includes(t.status));
  res.json({ queue });
}));

api.patch('/admin/transactions/:id/review', auth, adminOnly, wrap(async (req, res) => {
  const txn = await store.getTransaction(req.params.id);
  check(txn, 'Transaction not found.');
  check(['approved', 'rejected'].includes(req.body.decision), "Send { decision: 'approved' } or { decision: 'rejected' }.");

  const updated = await store.updateTransaction(txn._id, {
    reviewStatus: req.body.decision,
    status: req.body.decision === 'approved'
      ? (txn.stripePaymentIntentId ? 'succeeded' : 'pending')
      : 'failed',
  });
  res.json({ transaction: updated });
}));

module.exports = api;
