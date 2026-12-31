const BASE = import.meta.env.VITE_API_URL || '';
export function token() { return localStorage.getItem('payflow_token'); }
export async function api(path, opts = {}) {
  const headers = { 'Content-Type': 'application/json', ...(token() ? { Authorization: `Bearer ${token()}` } : {}), ...(opts.headers || {}) };
  const res = await fetch(BASE + path, { ...opts, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
export const newIdempotencyKey = () => 'idem_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
export const money = (n) => '$' + Number(n || 0).toFixed(2);
export const pct = (n) => Math.round(Number(n || 0) * 100) + '%';
