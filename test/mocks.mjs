// Mock Paddle API and Resend: replaces fetch for their addresses only.
import { createHmac } from 'node:crypto';

export const PRICE = 'pri_01testtesttesttesttesttest';
export const SECRET = 'whsec_test';
export const txnId = (n) => 'txn_' + String(n).padStart(26, '0');
export const sign = (body, secret = SECRET, ts = Math.floor(Date.now() / 1000)) =>
  `ts=${ts};h1=${createHmac('sha256', secret).update(`${ts}:${body}`).digest('hex')}`;
export const txn = (id, status = 'completed', price = PRICE) => ({ id, status, customer_id: 'ctm_1', currency_code: 'USD', items: [{ price: { id: price } }], details: { totals: { total: '900' } } });

export function mocks() {
  const m = { txns: new Map(), email: 'buyer@example.com', mail: [] };
  const real = globalThis.fetch;
  const reply = (o, status = 200) => new Response(JSON.stringify(o), { status });
  m.fetch = async (url, init) => {
    const u = String(url);
    if (u.startsWith('http://paddle.test/transactions/')) {
      const t = m.txns.get(u.split('/').pop());
      return t ? reply({ data: t }) : reply({}, 404);
    }
    if (u.startsWith('http://paddle.test/customers/')) return reply({ data: { email: m.email } });
    if (u.startsWith('http://resend.test')) {
      const b = JSON.parse(init.body);
      m.mail.push({ to: b.to[0], code: b.text.match(/\d{6}/)[0] });
      return reply({});
    }
    return real(url, init);
  };
  m.install = () => (globalThis.fetch = m.fetch);
  m.restore = () => (globalThis.fetch = real);
  return m;
}
export const testEnv = (DB) => ({
  DB, PADDLE_ENV: 'sandbox', PADDLE_PRICE_ID: PRICE, PRICE_LABEL: '$9', MAIL_FROM: 'a@b.test',
  PADDLE_CLIENT_TOKEN: 'test_token', PADDLE_API_KEY: 'key', PADDLE_WEBHOOK_SECRET: SECRET, RESEND_API_KEY: 're_test',
  PADDLE_API_BASE: 'http://paddle.test', RESEND_API_URL: 'http://resend.test',
});
