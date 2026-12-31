const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const mongoose = require('mongoose');

const { config, validate } = require('./config');
const store = require('./store');
const { errorHandler, hashPassword } = require('./utils');
const { PRODUCTS } = require('./seedData');

validate();

const app = express();
if (config.trustProxy) app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(helmet());
app.use(cors({ origin: config.clientUrl }));

// Stripe verifies its signature against the raw request body, so the webhook
// route has to be mounted before the JSON body parser. Don't move this.
app.use('/api/webhooks', express.raw({ type: 'application/json' }), require('./webhook'));
app.use(express.json({ limit: '100kb' }));

// Nothing fancy — just enough so one script can't hammer the auth endpoints.
app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, max: 300, standardHeaders: true, legacyHeaders: false }));
app.use('/api/auth', rateLimit({ windowMs: 15 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false }));

app.use('/api', require('./routes'));
app.use(errorHandler);

// Seed the demo catalogue/accounts the first time the app runs.
// Never in production — real deployments create their own admin.
async function seedIfEmpty() {
  if (config.isProd) return;
  if ((await store.listProducts()).length) return;
  for (const p of PRODUCTS) await store.createProduct(p);
  const addUser = async (name, email, password, role) => {
    if (!(await store.findUserByEmail(email))) {
      await store.createUser({ name, email, passwordHash: hashPassword(password), role });
    }
  };
  await addUser('Demo User', 'demo@payflow.dev', 'Demo@123', 'user');
  await addUser('PayFlow Admin', 'admin@payflow.dev', 'Admin@123', 'admin');
  console.log('Seeded demo products and accounts (demo@payflow.dev / admin@payflow.dev)');
}

async function start() {
  try {
    await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 3000 });
    store.setMongo(true);
    console.log('Connected to MongoDB');
  } catch (err) {
    if (config.isProd) {
      console.error('Could not connect to MongoDB, and production has no in-memory fallback. Shutting down.');
      console.error(err.message);
      process.exit(1);
    }
    console.warn('MongoDB not reachable — using the in-memory store (data resets on restart).');
  }

  await seedIfEmpty();
  app.listen(config.port, () => {
    console.log(
      `PayFlow API listening on port ${config.port}` +
      ` (${config.isProd ? 'production' : 'development'}, store: ${store.usingMongo ? 'mongodb' : 'in-memory'},` +
      ` stripe: ${config.stripeSecretKey ? 'configured' : 'mock'})`
    );
  });
}

if (require.main === module) start();

module.exports = app;
