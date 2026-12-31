import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { api, token, money, pct, newIdempotencyKey } from './api.js';

// Small inline icons (kept dependency-free on purpose)
const Icon = ({ d }) => (
  <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);
const icons = {
  shop: 'M6 7h15l-1.5 9h-12z M6 7L5 3H2 M9 20a1 1 0 1 0 0 .01 M17 20a1 1 0 1 0 0 .01',
  ledger: 'M5 3h13a1 1 0 0 1 1 1v15a1 1 0 0 1-1 1H5z M9 8h6 M9 12h6 M9 16h4',
  shield: 'M12 3l7 3v5c0 5-3.5 8-7 10-3.5-2-7-5-7-10V6z M9 12l2 2 4-4',
  sun: 'M12 17a5 5 0 1 0 0-10 5 5 0 0 0 0 10z M12 2v2 M12 20v2 M2 12h2 M20 12h2 M4.9 4.9l1.4 1.4 M17.7 17.7l1.4 1.4 M4.9 19.1l1.4-1.4 M17.7 6.3l1.4-1.4',
  moon: 'M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z',
};

const statusPill = (s) => {
  if (s === 'succeeded') return 'ok';
  if (['flagged', 'failed'].includes(s)) return 'bad';
  if (['requires_review', 'pending', 'partially_refunded'].includes(s)) return 'warn';
  return 'neutral';
};
const ScoreBar = ({ score }) => {
  const s = Number(score || 0);
  const cls = s >= 0.8 ? 'high' : s >= 0.3 ? 'med' : '';
  return <div className="row"><div className="scorebar"><div className={`scorefill ${cls}`} style={{ width: `${Math.round(s * 100)}%` }} /></div><span className="mono">{pct(s)}</span></div>;
};

export default function App() {
  const [view, setView] = useState('shop');
  const [user, setUser] = useState(() => JSON.parse(localStorage.getItem('payflow_user') || 'null'));
  const [products, setProducts] = useState([]);
  const [cart, setCart] = useState({}); // productId -> qty
  const [txns, setTxns] = useState([]);
  const [stats, setStats] = useState(null);
  const [queue, setQueue] = useState([]);
  const [authOpen, setAuthOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [notice, setNotice] = useState(null); // {type,text}
  const [idemKey] = useState(() => newIdempotencyKey());
  const [riskPreview, setRiskPreview] = useState(null);
  const [clientCtx, setClientCtx] = useState({ isInternational: false, isNewDevice: true });
  // Dark is the house style; light is there for daylight and glare. The
  // initial value is also set by the inline script in index.html so the
  // page doesn't flash light first and then switch.
  const [theme, setTheme] = useState(() => document.documentElement.dataset.theme || 'dark');
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('payflow_theme', theme);
  }, [theme]);
  const toggleTheme = () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'));

  const loadProducts = useCallback(async () => { try { setProducts((await api('/api/products')).products); } catch {} }, []);
  const loadTxns = useCallback(async () => {
    if (!token()) return;
    try { setTxns((await api('/api/transactions')).transactions); } catch {}
  }, []);
  const loadAdmin = useCallback(async () => {
    if (user?.role !== 'admin') return;
    try {
      setStats((await api('/api/admin/stats')).stats);
      setQueue((await api('/api/admin/review-queue')).queue);
    } catch {}
  }, [user]);

  useEffect(() => { loadProducts(); }, [loadProducts]);
  useEffect(() => { loadTxns(); loadAdmin(); }, [loadTxns, loadAdmin, view]);

  const params = new URLSearchParams(location.search);
  useEffect(() => {
    if (params.get('payment') === 'success') setNotice({ type: 'ok', text: 'Thanks — Stripe confirmed your payment. You will find it under My payments.' });
    if (params.get('payment') === 'cancelled') setNotice({ type: 'warn', text: 'You cancelled checkout, so nothing was charged.' });
    // only on first load, to pick up the ?payment=... Stripe redirect
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cartItems = useMemo(() => Object.entries(cart).filter(([, q]) => q > 0)
    .map(([id, qty]) => { const p = products.find((x) => String(x._id) === id); return p && { productId: id, name: p.name, price: p.price, qty }; }), [cart, products]);
  const total = cartItems.reduce((s, i) => s + i.price * i.qty, 0);

  const saveSession = (data) => {
    localStorage.setItem('payflow_token', data.token);
    localStorage.setItem('payflow_user', JSON.stringify(data.user));
    setUser(data.user);
  };
  const logout = () => { localStorage.removeItem('payflow_token'); localStorage.removeItem('payflow_user'); setUser(null); setTxns([]); setView('shop'); };

  async function previewRisk() {
    if (!user) return setAuthOpen(true);
    setBusy('risk');
    try { setRiskPreview(await api('/api/risk/score', { method: 'POST', body: JSON.stringify({ amount: total, items: cartItems, client: clientCtx }) })); }
    catch (e) { setNotice({ type: 'err', text: e.message }); }
    finally { setBusy(''); }
  }

  async function checkout() {
    if (!user) return setAuthOpen(true);
    setBusy('pay');
    try {
      const data = await api('/api/payments/create-checkout', {
        method: 'POST',
        headers: { 'Idempotency-Key': idemKey },
        body: JSON.stringify({ items: cartItems, client: clientCtx, idempotencyKey: idemKey }),
      });
      if (data.checkoutUrl) { location.href = data.checkoutUrl; return; }
      if (data.mock) { // simulated Stripe: confirm locally like a webhook would
        await api(`/api/payments/mock-confirm/${data.transaction._id}`, { method: 'POST', body: '{}' });
        setNotice({ type: 'ok', text: `That's gone through (${money(total)}). This is the local mock checkout — add your Stripe keys in server/.env to take real payments.` });
      }
      setCart({}); setView('ledger'); loadTxns();
    } catch (e) { setNotice({ type: 'err', text: e.message }); }
    finally { setBusy(''); }
  }

  async function refund(t) {
    if (!confirm(`Refund ${money(t.amount)} for this transaction?`)) return;
    try { await api(`/api/transactions/${t._id}/refund`, { method: 'POST', body: '{}' }); setNotice({ type: 'ok', text: 'Refund processed.' }); loadTxns(); loadAdmin(); }
    catch (e) { setNotice({ type: 'err', text: e.message }); }
  }
  async function review(t, decision) {
    try { await api(`/api/admin/transactions/${t._id}/review`, { method: 'PATCH', body: JSON.stringify({ decision }) }); loadAdmin(); loadTxns(); }
    catch (e) { setNotice({ type: 'err', text: e.message }); }
  }

  const byStatusBars = useMemo(() => {
    if (!stats) return [];
    return Object.entries(stats.byStatus || {}).map(([k, v]) => ({ k, v }));
  }, [stats]);
  const maxBar = Math.max(1, ...byStatusBars.map((b) => b.v));

  const TxnTable = ({ rows, admin = false }) => (
    <div style={{ overflowX: 'auto' }}>
      <table><thead><tr><th>Transaction</th><th>Items</th><th>Amount</th><th>Status</th><th>Risk score</th><th>Date</th><th></th></tr></thead>
        <tbody>{rows.length ? rows.map((t) => (
          <tr key={t._id}>
            <td className="mono" style={{ fontSize: 12 }}>{String(t._id).slice(0, 14)}<br /><span style={{ color: 'var(--muted)' }}>{t.userEmail}</span></td>
            <td>{(t.items || []).map((i) => `${i.name} ×${i.qty}`).join(', ')}</td>
            <td className="mono">{money(t.amount)}{t.refundedAmount > 0 && <div className="hint">refunded {money(t.refundedAmount)}</div>}</td>
            <td><span className={`pill ${statusPill(t.status)}`}>{t.status.replace(/_/g, ' ')}</span>{t.reviewStatus === 'pending' && <div className="hint">awaiting review</div>}</td>
            <td><ScoreBar score={t.riskScore} /><div className="hint">{t.riskLevel || ''} · {t.riskModelVersion || t.metadata?.riskSource || ''}</div></td>
            <td className="hint">{new Date(t.createdAt).toLocaleString()}</td>
            <td style={{ whiteSpace: 'nowrap' }}>
              {admin && t.reviewStatus === 'pending' && <><button className="btn small" style={{ marginRight: 6 }} onClick={() => review(t, 'approved')}>Approve</button><button className="btn ghost small" onClick={() => review(t, 'rejected')}>Reject</button></>}
              {!admin && t.status === 'succeeded' && <button className="btn ghost small" onClick={() => refund(t)}>Refund</button>}
            </td>
          </tr>)) : <tr><td colSpan="7" className="hint" style={{ padding: 18 }}>Nothing here yet. Once you check out, the payment lands in this list along with its risk score.</td></tr>}
        </tbody></table>
    </div>
  );

  return (
    <div className="shell">
      <aside className="rail">
        <div className="logo">Pay<span>Flow</span></div>
        <p className="tagline">A small payment platform with a fraud-detection habit. Every order gets checked before it's charged.</p>
        <button className={`navbtn ${view === 'shop' ? 'on' : ''}`} onClick={() => setView('shop')}><Icon d={icons.shop} /> Shop</button>
        <button className={`navbtn ${view === 'ledger' ? 'on' : ''}`} onClick={() => setView('ledger')}><Icon d={icons.ledger} /> My payments {txns.length > 0 && <span className="badge">{txns.length}</span>}</button>
        {user?.role === 'admin' && <button className={`navbtn ${view === 'admin' ? 'on' : ''}`} onClick={() => setView('admin')}><Icon d={icons.shield} /> Risk desk {queue.length > 0 && <span className="badge">{queue.length}</span>}</button>}
        <div className="spacer" />
        <button className="themebtn" onClick={toggleTheme} aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`}>
          <Icon d={theme === 'dark' ? icons.sun : icons.moon} /> {theme === 'dark' ? 'Light mode' : 'Dark mode'}
        </button>
        {user ? (
          <div className="userbox"><b>{user.name}</b><span style={{ color: '#93a7c4' }}>{user.email} · {user.role}</span>
            <div style={{ marginTop: 10 }}><button className="btn ghost small" onClick={logout}>Log out</button></div></div>
        ) : <button className="btn amber" onClick={() => setAuthOpen(true)}>Log in / Sign up</button>}
      </aside>

      <main className="main">
        {notice && <div className={`alert ${notice.type}`} role="status">{notice.text} <button className="btn ghost small" style={{ float: 'right' }} onClick={() => setNotice(null)}>Dismiss</button></div>}

        {view === 'shop' && (
          <>
            <h1>Shop</h1>
            <p className="lede">Before we charge your card, we give the order a quick once-over for anything that looks off. Most orders sail through in a second — the unusual ones wait for a person to take a look.</p>
            <div className="grid">
              {products.map((p) => (
                <article className="card" key={p._id}>
                  {p.image && <img src={p.image} alt={p.name} loading="lazy" />}
                  <div className="body"><h3>{p.name}</h3><p>{p.description}</p>
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <span className="price">{money(p.price)}</span>
                      <span className="qty"><button aria-label="Decrease" onClick={() => setCart({ ...cart, [p._id]: Math.max(0, (cart[p._id] || 0) - 1) })}>−</button><b>{cart[p._id] || 0}</b><button aria-label="Increase" onClick={() => setCart({ ...cart, [p._id]: (cart[p._id] || 0) + 1 })}>+</button></span>
                    </div></div>
                </article>))}
            </div>
            {products.length === 0 && <p className="hint">No products yet — start the API server (it seeds demo products on first run).</p>}

            {cartItems.length > 0 && (
              <div className="cartbar">
                <div><small>{cartItems.reduce((s, i) => s + i.qty, 0)} item(s) · {cartItems.map((i) => i.name).join(', ')}</small><span className="total">{money(total)}</span></div>
                <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <label className="check" style={{ color: '#c6d4e8', margin: 0 }}><input type="checkbox" checked={clientCtx.isInternational} onChange={(e) => setClientCtx({ ...clientCtx, isInternational: e.target.checked })} /> International</label>
                  <label className="check" style={{ color: '#c6d4e8', margin: 0 }}><input type="checkbox" checked={clientCtx.isNewDevice} onChange={(e) => setClientCtx({ ...clientCtx, isNewDevice: e.target.checked })} /> New device</label>
                  <button className="btn ghost" disabled={busy === 'risk'} onClick={previewRisk}>{busy === 'risk' ? 'Scoring…' : 'Check fraud risk'}</button>
                  <button className="btn amber" disabled={busy === 'pay'} onClick={checkout}>{busy === 'pay' ? 'Processing…' : 'Pay now'}</button>
                </div>
              </div>
            )}

            {riskPreview && (
              <div className="panel" style={{ marginTop: 20 }}>
                <h2>Risk preview for this cart</h2>
                <div className="riskmeter"><span className="big">{pct(riskPreview.risk_score)}</span> <span className={`pill ${riskPreview.risk_level === 'high' ? 'bad' : riskPreview.risk_level === 'medium' ? 'warn' : 'ok'}`}>{riskPreview.risk_level} risk</span>
                  <div className="hint" style={{ marginTop: 6 }}>Scored by {riskPreview.source}</div>
                  <div className="scorebar" style={{ marginTop: 10, height: 12 }}><div className={`scorefill ${riskPreview.risk_score >= 0.8 ? 'high' : riskPreview.risk_score >= 0.3 ? 'med' : ''}`} style={{ width: `${Math.round(riskPreview.risk_score * 100)}%` }} /></div></div>
                <p className="hint">{riskPreview.risk_score >= 0.8 ? 'This one is over the line — checkout would be stopped and logged. If this is genuinely you, untick New device / International, or try a smaller order.' : 'Under the block line, so you can check out. Anything in the middle gets held for a person on the risk desk rather than going through automatically.'}</p>
                {riskPreview.reasons?.length > 0 && <p className="hint">What stood out: {riskPreview.reasons.join('; ')}.</p>}
              </div>
            )}
          </>
        )}

        {view === 'ledger' && (
          <>
            <h1>{user?.role === 'admin' ? 'All payments' : 'My payments'}</h1>
            <p className="lede">Everything you've paid for (and a few things that didn't go through), with the risk score that decided what happened next.</p>
            {!user ? <div className="panel"><p>Log in and your payments will show up here.</p><button className="btn" onClick={() => setAuthOpen(true)}>Log in</button></div>
              : <div className="panel"><TxnTable rows={txns} /></div>}
          </>
        )}

        {view === 'admin' && user?.role === 'admin' && (
          <>
            <h1>Risk desk</h1>
            <p className="lede">How the money's flowing, and the payments that need a human decision. Approve one to let it through, reject it to stop it.</p>
            {stats && <div className="statgrid">
              <div className="stat"><div className="k">Transactions</div><div className="v">{stats.totalTransactions}</div></div>
              <div className="stat"><div className="k">Volume</div><div className="v">{money(stats.totalVolume)}</div></div>
              <div className="stat"><div className="k">Succeeded</div><div className="v">{stats.succeeded}</div></div>
              <div className="stat"><div className="k">Flagged / review</div><div className="v risk">{stats.flagged}</div></div>
              <div className="stat"><div className="k">Refunds</div><div className="v">{stats.refunds}</div></div>
              <div className="stat"><div className="k">Avg risk score</div><div className="v risk">{pct(stats.avgRiskScore)}</div></div>
            </div>}
            {byStatusBars.length > 0 && <div className="panel"><h2>Transactions by status</h2>
              <div className="bars">{byStatusBars.map((b) => <div key={b.k} style={{ flex: 1 }}><div className={`bar ${b.k.includes('flag') || b.k.includes('review') ? 'amber' : b.k === 'succeeded' ? 'teal' : ''}`} style={{ height: `${Math.max(6, (b.v / maxBar) * 130)}px` }} /><div className="barlbl">{b.k.replace(/_/g, ' ')} · {b.v}</div></div>)}</div></div>}
            <div className="panel"><h2>Review queue ({queue.length})</h2><TxnTable rows={queue} admin /></div>
            <div className="panel"><h2>Recent ledger</h2><TxnTable rows={txns.slice(0, 15)} admin /></div>
          </>
        )}
      </main>

      {authOpen && <AuthModal onClose={() => setAuthOpen(false)} onDone={(data) => { saveSession(data); setAuthOpen(false); setNotice({ type: 'ok', text: `Welcome, ${data.user.name}.` }); loadTxns(); }} />}
    </div>
  );
}

function AuthModal({ onClose, onDone }) {
  const [mode, setMode] = useState('login');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  async function submit(e) {
    e.preventDefault(); setBusy(true); setErr('');
    try {
      const path = mode === 'login' ? '/api/auth/login' : '/api/auth/register';
      onDone(await api(path, { method: 'POST', body: JSON.stringify(form) }));
    } catch (ex) { setErr(ex.message); } finally { setBusy(false); }
  }
  const fill = (email, password) => { setForm({ name: '', email, password }); setMode('login'); };
  return (
    <div className="modalwrap" onClick={onClose}>
      <div className="modal" onClick={(e) => e.stopPropagation()} role="dialog" aria-modal="true" aria-label="Log in to PayFlow">
        <h2>{mode === 'login' ? 'Log in' : 'Create account'}</h2>
        {err && <div className="alert err">{err}</div>}
        <form onSubmit={submit}>
          {mode === 'register' && <div className="field"><label>Name</label><input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>}
          <div className="field"><label>Email</label><input required type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></div>
          <div className="field"><label>Password</label><input required type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></div>
          <button className="btn" style={{ width: '100%' }} disabled={busy}>{busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Sign up'}</button>
        </form>
        <p className="hint" style={{ marginTop: 14 }}>
          Just looking around? These demo accounts are seeded the first time the server runs:<br />
          <button className="btn ghost small" onClick={() => fill('demo@payflow.dev', 'Demo@123')}>User — demo@payflow.dev</button>{' '}
          <button className="btn ghost small" onClick={() => fill('admin@payflow.dev', 'Admin@123')}>Admin — admin@payflow.dev</button>
        </p>
        <button className="btn ghost small" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>{mode === 'login' ? 'New here? Create an account' : 'Already have an account? Log in'}</button>
      </div>
    </div>
  );
}
