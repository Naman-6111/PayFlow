const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { config } = require('./config');

function signToken(user) {
  return jwt.sign(
    { id: user._id, email: user.email, role: user.role },
    config.jwtSecret,
    { expiresIn: '7d' }
  );
}

function auth(req, res, next) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'You need to log in first.' });
  }
  try {
    req.user = jwt.verify(header.slice(7), config.jwtSecret);
    next();
  } catch {
    res.status(401).json({ error: 'Your session has expired. Please log in again.' });
  }
}

function adminOnly(req, res, next) {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'This is for admins only.' });
  }
  next();
}

const hashPassword = (plain) => bcrypt.hashSync(plain, 10);
const passwordMatches = (plain, hash) => bcrypt.compareSync(plain, hash);

// tiny async wrapper so route handlers don't each need their own try/catch
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

// ---------- input checks (kept deliberately simple) ----------

const validEmail = (v) => typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);

function check(cond, message) {
  if (!cond) {
    const err = new Error(message);
    err.status = 400;
    throw err;
  }
}

const isIntInRange = (v, min, max) => Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max;

// ---------- error handling ----------
// Clients get a friendly sentence, we keep the details in the server log.

function errorHandler(err, req, res, next) {
  if (err.code === 11000) err = withStatus('That record already exists.', 409);
  if (err.name === 'ValidationError') err = withStatus('Some of the details you entered are not valid.', 400);
  console.error(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl} ->`, err.message);
  res.status(err.status || 500).json({
    error: err.status ? err.message : 'Something went wrong on our side. Please try again in a moment.',
  });
}

function withStatus(message, status) {
  const e = new Error(message);
  e.status = status;
  return e;
}

// ---------- fraud features ----------
// These features are mirrored in ml-service/features.py — if you add one
// here, add it there too (and retrain).

function buildFeatures({ amount, items, ctx = {}, client = {} }) {
  const now = new Date();
  const itemCount = (items || []).reduce((sum, i) => sum + (i.qty || 1), 0) || 1;
  const avgAmount = ctx.user_avg_amount || 0;
  const hour = now.getHours();

  return {
    amount: Number(amount || 0),
    amount_log: Math.log1p(Number(amount || 0)),
    amount_per_item: Number(((amount || 0) / itemCount).toFixed(2)),
    hour,
    day_of_week: now.getDay(),
    hour_is_night: hour >= 0 && hour <= 5 ? 1 : 0,
    items_count: itemCount,
    user_txn_count_1h: ctx.user_txn_count_1h || 0,
    user_txn_count_24h: ctx.user_txn_count_24h || 0,
    user_avg_amount: avgAmount,
    amount_vs_user_avg_ratio: avgAmount > 0 ? Number(((amount || 0) / avgAmount).toFixed(3)) : 1,
    time_since_last_txn_min: Math.min(ctx.time_since_last_txn_min ?? 1440, 10080),
    failed_attempts_24h: ctx.failed_attempts_24h || 0,
    is_international: client.isInternational ? 1 : 0,
    is_new_device: client.isNewDevice === false ? 0 : 1,
    velocity_ratio: (ctx.user_txn_count_1h || 0) / Math.max(1, (ctx.user_txn_count_24h || 0) + 1),
  };
}

// Used only if the ML service is unreachable. Rough is fine — it's a safety net.
function heuristicRisk(f) {
  let score = 0;
  score += Math.min(0.25, Math.max(0, f.amount_vs_user_avg_ratio - 1) * 0.08);
  score += Math.min(0.2, f.user_txn_count_1h * 0.05);
  score += Math.min(0.15, f.failed_attempts_24h * 0.05);
  if (f.hour_is_night) score += 0.08;
  if (f.is_international) score += 0.1;
  if (f.is_new_device) score += 0.07;
  if (f.time_since_last_txn_min < 5) score += 0.1;
  if (f.amount > 500) score += 0.08;
  return Math.max(0, Math.min(0.99, score));
}

const riskLevel = (score) => (score >= 0.8 ? 'high' : score >= 0.3 ? 'medium' : 'low');

module.exports = {
  signToken, auth, adminOnly, hashPassword, passwordMatches, wrap, errorHandler,
  withStatus, check, validEmail, isIntInRange, buildFeatures, heuristicRisk, riskLevel,
};
