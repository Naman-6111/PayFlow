// Thin data layer over Mongoose. When Mongo isn't connected (local dev,
// fresh clone) it quietly falls back to plain arrays with the same function
// signatures, so routes never care which one they're talking to.
// Production never uses the fallback — config.validate() requires Mongo.
const { User, Product, Transaction } = require('./models');
const crypto = require('crypto');

let useMongo = false;
const mem = { users: [], products: [], transactions: [] };
const rid = (p) => p + '_' + crypto.randomBytes(6).toString('hex');
const plain = (d) => (d && d.toObject ? d.toObject() : d);

async function createUser(u) {
  if (useMongo) return plain(await User.create(u));
  const doc = { _id: rid('usr'), ...u, createdAt: new Date(), updatedAt: new Date() };
  mem.users.push(doc); return doc;
}
async function findUserByEmail(email) {
  if (useMongo) return plain(await User.findOne({ email: String(email).toLowerCase() }));
  return mem.users.find((x) => x.email === String(email).toLowerCase()) || null;
}
async function findUserById(id) {
  if (useMongo) return plain(await User.findById(id).catch(() => null));
  return mem.users.find((x) => x._id === id) || null;
}
async function listProducts() {
  if (useMongo) return (await Product.find({ active: true }).sort({ createdAt: -1 })).map(plain);
  return mem.products.filter((p) => p.active !== false);
}
async function createProduct(p) {
  if (useMongo) return plain(await Product.create(p));
  const doc = { _id: rid('prd'), active: true, stock: 100, ...p, createdAt: new Date() };
  mem.products.push(doc); return doc;
}
async function createTransaction(t) {
  if (useMongo) return plain(await Transaction.create(t));
  const doc = { _id: rid('txn'), refundedAmount: 0, events: [{ type: 'created', at: new Date() }], ...t, createdAt: new Date(), updatedAt: new Date() };
  mem.transactions.push(doc); return doc;
}
async function getTransaction(id) {
  if (useMongo) return plain(await Transaction.findById(id).catch(() => null));
  return mem.transactions.find((x) => x._id === id) || null;
}
async function findByIdempotencyKey(key) {
  if (!key) return null;
  if (useMongo) return plain(await Transaction.findOne({ idempotencyKey: key }));
  return mem.transactions.find((x) => x.idempotencyKey === key) || null;
}
async function findByStripeSession(sid) {
  if (useMongo) return plain(await Transaction.findOne({ stripeSessionId: sid }));
  return mem.transactions.find((x) => x.stripeSessionId === sid) || null;
}
async function updateTransaction(id, patch) {
  if (useMongo) return plain(await Transaction.findByIdAndUpdate(id, patch, { new: true }));
  const t = mem.transactions.find((x) => x._id === id);
  if (!t) return null;
  Object.assign(t, patch, { updatedAt: new Date() });
  t.events = [...(t.events || []), { type: patch.status || 'updated', at: new Date() }];
  return t;
}
async function listTransactions(filter = {}, limit = 100) {
  const q = {};
  if (filter.userEmail) q.userEmail = filter.userEmail;
  if (filter.status) q.status = filter.status;
  if (useMongo) return (await Transaction.find(q).sort({ createdAt: -1 }).limit(limit)).map(plain);
  return mem.transactions.filter((t) =>
    (!q.userEmail || t.userEmail === q.userEmail) && (!q.status || t.status === q.status)).slice(0, limit);
}
async function userRiskContext(email) {
  const txns = await listTransactions({ userEmail: email }, 500);
  const now = Date.now(), h = 3600e3;
  const lastHour = txns.filter((t) => now - new Date(t.createdAt).getTime() < h);
  const lastDay = txns.filter((t) => now - new Date(t.createdAt).getTime() < 24 * h);
  const amounts = txns.map((t) => t.amount || 0);
  const avg = amounts.length ? amounts.reduce((a, b) => a + b, 0) / amounts.length : 0;
  const last = txns[0];
  return {
    user_txn_count_1h: lastHour.length, user_txn_count_24h: lastDay.length,
    user_avg_amount: Number(avg.toFixed(2)),
    time_since_last_txn_min: last ? Math.round((now - new Date(last.createdAt).getTime()) / 60000) : 1440,
    failed_attempts_24h: lastDay.filter((t) => t.status === 'failed' || t.status === 'flagged').length,
  };
}
async function stats() {
  const all = await listTransactions({}, 5000);
  const succeeded = all.filter((t) => ['succeeded'].includes(t.status));
  return {
    totalTransactions: all.length,
    totalVolume: Number(all.filter((t) => t.status !== 'failed').reduce((s, t) => s + (t.amount || 0), 0).toFixed(2)),
    succeeded: succeeded.length,
    flagged: all.filter((t) => ['flagged', 'requires_review'].includes(t.status)).length,
    refunds: all.filter((t) => String(t.status).includes('refunded')).length,
    avgRiskScore: all.length ? Number((all.reduce((s, t) => s + (t.riskScore || 0), 0) / all.length).toFixed(3)) : 0,
    byStatus: all.reduce((m, t) => ((m[t.status] = (m[t.status] || 0) + 1), m), {}),
  };
}
module.exports = {
  setMongo(v) { useMongo = v; }, get usingMongo() { return useMongo; },
  createUser, findUserByEmail, findUserById, listProducts, createProduct,
  createTransaction, getTransaction, findByIdempotencyKey, findByStripeSession,
  updateTransaction, listTransactions, userRiskContext, stats, _mem: mem,
};
