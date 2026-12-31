// One-off seed script: `npm run seed`
// Adds the demo products and the two demo accounts (see README).
// Note: with the in-memory store this won't persist — you need MongoDB running.

require('dotenv').config();
const mongoose = require('mongoose');
const store = require('./store');
const { config } = require('./config');
const { hashPassword } = require('./utils');
const { PRODUCTS } = require('./seedData');

(async () => {
  try {
    await mongoose.connect(config.mongoUri, { serverSelectionTimeoutMS: 3000 });
    store.setMongo(true);
  } catch {
    console.warn('MongoDB is not reachable, so this seed will not persist. Is it running?');
  }

  const existing = await store.listProducts();
  for (const p of PRODUCTS) {
    if (!existing.some((x) => x.name === p.name)) await store.createProduct(p);
  }

  const demoUsers = [
    ['Demo User', 'demo@payflow.dev', 'Demo@123', 'user'],
    ['PayFlow Admin', 'admin@payflow.dev', 'Admin@123', 'admin'],
  ];
  for (const [name, email, password, role] of demoUsers) {
    if (!(await store.findUserByEmail(email))) {
      await store.createUser({ name, email, passwordHash: hashPassword(password), role });
    }
  }

  console.log('Done. Demo user: demo@payflow.dev / Demo@123 · Admin: admin@payflow.dev / Admin@123');
  process.exit(0);
})();
