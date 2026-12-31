// Central place for env vars. In production we fail fast if something
// important is missing instead of half-running with fallbacks nobody noticed.

require('dotenv').config();

const isProd = process.env.NODE_ENV === 'production';

const config = {
  isProd,
  port: Number(process.env.PORT || 5000),
  mongoUri: process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/payflow',
  jwtSecret: process.env.JWT_SECRET || '',
  clientUrl: process.env.CLIENT_URL || 'http://localhost:5173',
  stripeSecretKey: process.env.STRIPE_SECRET_KEY || '',
  stripeWebhookSecret: process.env.STRIPE_WEBHOOK_SECRET || '',
  stripeCurrency: (process.env.STRIPE_CURRENCY || 'usd').toLowerCase(),
  mlServiceUrl: (process.env.ML_SERVICE_URL || 'http://127.0.0.1:8001').replace(/\/$/, ''),
  riskBlockAt: Number(process.env.RISK_BLOCK_THRESHOLD || 0.8),
  riskReviewAt: Number(process.env.RISK_REVIEW_THRESHOLD || 0.3),
  trustProxy: process.env.TRUST_PROXY === 'true',
};

// These are only *required* in production. Locally we happily run with
// the in-memory store / mock Stripe so a fresh clone works instantly.
function validate() {
  const missing = [];
  if (isProd) {
    if (!process.env.MONGO_URI) missing.push('MONGO_URI');
    if (!config.jwtSecret || config.jwtSecret.length < 32 || config.jwtSecret.includes('change-me'))
      missing.push('JWT_SECRET (needs to be a long random string, 32+ chars)');
    if (!config.stripeSecretKey) missing.push('STRIPE_SECRET_KEY');
    if (!config.stripeWebhookSecret) missing.push('STRIPE_WEBHOOK_SECRET');
    if (!process.env.CLIENT_URL?.startsWith('https://'))
      missing.push('CLIENT_URL (should be your public https URL in production)');
  }
  if (missing.length) {
    console.error('\nPayFlow cannot start — missing/invalid environment variables:');
    missing.forEach((m) => console.error(`  - ${m}`));
    console.error('See server/.env.example. In production there are no mock fallbacks.\n');
    process.exit(1);
  }
  if (!isProd && !config.jwtSecret) config.jwtSecret = 'dev-only-secret-not-for-production';
}

module.exports = { config, validate };
