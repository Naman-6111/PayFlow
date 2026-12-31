const mongoose = require('mongoose');

const UserSchema = new mongoose.Schema({
  name: String, email: { type: String, unique: true, lowercase: true },
  passwordHash: String, role: { type: String, enum: ['user', 'admin'], default: 'user' },
}, { timestamps: true });

const ProductSchema = new mongoose.Schema({
  name: String, description: String, price: Number, currency: { type: String, default: 'usd' },
  image: String, category: String, active: { type: Boolean, default: true }, stock: { type: Number, default: 100 },
}, { timestamps: true });

const TransactionSchema = new mongoose.Schema({
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  userEmail: String, items: [{ product: String, name: String, qty: Number, price: Number }],
  amount: Number, currency: { type: String, default: 'usd' },
  status: { type: String, enum: ['created', 'pending', 'succeeded', 'failed', 'refunded', 'partially_refunded', 'flagged', 'requires_review'], default: 'created' },
  stripeSessionId: String, stripePaymentIntentId: String, stripeChargeId: String,
  idempotencyKey: { type: String, unique: true, sparse: true },
  riskScore: Number, riskLevel: String, riskReasons: [String], riskFeatures: Object, riskModelVersion: String,
  reviewStatus: { type: String, enum: ['none', 'pending', 'approved', 'rejected'], default: 'none' },
  refundedAmount: { type: Number, default: 0 },
  metadata: Object, events: [{ type: String, at: { type: Date, default: Date.now } }],
}, { timestamps: true });

module.exports = {
  User: mongoose.models.User || mongoose.model('User', UserSchema),
  Product: mongoose.models.Product || mongoose.model('Product', ProductSchema),
  Transaction: mongoose.models.Transaction || mongoose.model('Transaction', TransactionSchema),
};
