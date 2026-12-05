import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker, { verifySignature } from '../worker/index.js';
import { d1 } from '../scripts/app-server.mjs';
import { mocks, testEnv, sign, txn, txnId, SECRET } from './mocks.mjs';

let env;
let m;
beforeEach(async () => {
  m = mocks();
  m.install();
  env = testEnv(await d1());
});
afterEach(() => m.restore());

const call = async (path, { method = 'GET', body, headers = {} } = {}) => {
  const r = await worker.fetch(new Request('https://app.test' + path, { method, headers, body }), env);
  return { status: r.status, body: await r.json(), cookie: r.headers.get('set-cookie')?.split(';')[0] };
};
const post = (path, o, headers = {}) => call(path, { method: 'POST', body: JSON.stringify(o), headers: { 'x-tt': '1', ...headers } });
const hook = (event_type, data, signature) => {
  const body = JSON.stringify({ event_type, data });
  return call('/api/paddle/webhook', { method: 'POST', body, headers: { 'paddle-signature': signature ?? sign(body) } });
};
const rows = () => env.DB.raw.prepare('SELECT * FROM purchases').all();
async function signIn(email) {
  assert.equal((await post('/api/auth/code', { email })).status, 200);
  const r = await post('/api/auth/verify', { email, code: m.mail.at(-1).code });
  assert.equal(r.status, 200);
  return { cookie: r.cookie };
}

test('signature: valid, wrong secret, tampered, stale, missing', async () => {
  const b = '{"a":1}';
  assert.equal(await verifySignature(SECRET, sign(b), b), true);
  assert.equal(await verifySignature(SECRET, sign(b, 'other'), b), false);
  assert.equal(await verifySignature(SECRET, sign(b), b + ' '), false);
  assert.equal(await verifySignature(SECRET, sign(b, SECRET, Math.floor(Date.now() / 1000) - 600), b), false);
  assert.equal(await verifySignature(SECRET, '', b), false);
  assert.equal(await verifySignature('', sign(b), b), false);
});

test('webhook rejects a bad signature with 401 and records nothing', async () => {
  assert.equal((await hook('transaction.completed', txn(txnId(1)), 'ts=1;h1=00')).status, 401);
  assert.equal(rows().length, 0);
});

test('webhook is idempotent and ignores other products', async () => {
  for (let i = 0; i < 3; i++) assert.equal((await hook('transaction.completed', txn(txnId(1)))).status, 200);
  await hook('transaction.completed', txn(txnId(2), 'completed', 'pri_other'));
  assert.equal(rows().length, 1);
  assert.equal(m.mail.length, 1);
});

test('claim: unknown, pending, other product, paid, bad id, missing header', async () => {
  const claim = (n) => post('/api/paddle/claim', { txn: txnId(n) });
  assert.equal((await claim(1)).body.state, 'unknown');
  m.txns.set(txnId(1), txn(txnId(1), 'ready'));
  assert.equal((await claim(1)).body.state, 'pending');
  m.txns.set(txnId(2), txn(txnId(2), 'completed', 'pri_other'));
  assert.equal((await claim(2)).body.state, 'unknown');
  m.txns.set(txnId(1), txn(txnId(1)));
  assert.equal((await claim(1)).body.state, 'paid');
  assert.equal(rows().length, 1);
  assert.equal(rows()[0].email, 'buyer@example.com');
  assert.equal((await post('/api/paddle/claim', { txn: 'nope' })).status, 400);
  assert.equal((await call('/api/paddle/claim', { method: 'POST', body: '{}' })).status, 403);
});

test('locked content needs a signed-in paid email; a refund relocks', async () => {
  assert.equal((await call('/api/full')).status, 403);
  await hook('transaction.completed', txn(txnId(1)));
  const me = await signIn('buyer@example.com');
  assert.equal((await call('/api/me', { headers: me })).body.paid, true);
  const full = await call('/api/full', { headers: me });
  assert.ok(full.body.techniques[0].what && full.body.problems.length);
  assert.ok(full.body.problems.every((p) => p.source.kind === 'original'));
  await hook('adjustment.created', { action: 'refund', status: 'pending_approval', transaction_id: txnId(1) });
  assert.equal((await call('/api/me', { headers: me })).body.paid, true);
  await hook('adjustment.updated', { action: 'refund', status: 'approved', transaction_id: txnId(1) });
  assert.equal((await call('/api/me', { headers: me })).body.paid, false);
  assert.equal((await call('/api/full', { headers: me })).status, 403);
  m.txns.set(txnId(1), txn(txnId(1)));
  assert.equal((await post('/api/paddle/claim', { txn: txnId(1) })).body.state, 'unknown');
});

test('refund arriving before the sale keeps it locked', async () => {
  await hook('adjustment.updated', { action: 'chargeback', status: 'approved', transaction_id: txnId(1) });
  await hook('transaction.completed', txn(txnId(1)));
  assert.equal(rows()[0].status, 'refunded');
});

test('sandbox purchases do not unlock live', async () => {
  await hook('transaction.completed', txn(txnId(1)));
  const me = await signIn('buyer@example.com');
  env.PADDLE_ENV = 'live';
  assert.equal((await call('/api/me', { headers: me })).body.paid, false);
});

test('codes: nothing is sent to non-buyers, five wrong tries burn a code', async () => {
  assert.equal((await post('/api/auth/code', { email: 'nobody@example.com' })).status, 200);
  assert.equal(m.mail.length, 0);
  await hook('transaction.completed', txn(txnId(1)));
  const { code } = m.mail[0];
  const wrong = code === '000000' ? '000001' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await post('/api/auth/verify', { email: 'buyer@example.com', code: wrong })).status, 400);
  assert.equal((await post('/api/auth/verify', { email: 'buyer@example.com', code })).status, 400);
});

test('sign-in emails stop at the daily cap, purchases included', async () => {
  env.CODE_DAILY_CAP = '2';
  for (let i = 1; i <= 4; i++) await hook('transaction.completed', txn(txnId(i)));
  assert.equal(m.mail.length, 2);
  assert.equal((await post('/api/auth/code', { email: 'buyer@example.com' })).status, 429);
});

test('without secrets there is no paywall and everything is open', async () => {
  delete env.PADDLE_WEBHOOK_SECRET;
  const me = (await call('/api/me')).body;
  assert.deepEqual([me.access, me.paddle], [true, null]);
  assert.equal((await call('/api/full')).status, 200);
  assert.equal((await post('/api/paddle/claim', { txn: txnId(1) })).status, 503);
});

test('owner: signs in without buying, even before buying is set up; admin is hidden from everyone else', async () => {
  env.OWNER_EMAIL = 'Owner@example.com';
  env.CODE_DAILY_CAP = '0';
  delete env.PADDLE_PRICE_ID;
  const me = await signIn('owner@example.com');
  assert.equal((await call('/api/me', { headers: me })).body.owner, true);
  assert.equal((await call('/api/admin', { headers: me })).body.setup.PADDLE_PRICE_ID, false);
  assert.equal((await call('/api/admin')).status, 404);
});

test('a buyer who is not the owner cannot read admin', async () => {
  env.OWNER_EMAIL = 'owner@example.com';
  await hook('transaction.completed', txn(txnId(1)));
  const me = await signIn('buyer@example.com');
  assert.equal((await call('/api/me', { headers: me })).body.owner, false);
  assert.equal((await call('/api/admin', { headers: me })).status, 404);
  env.PADDLE_PRICE_ID = 'pri_x';
  assert.equal((await call('/api/full')).status, 403);
});

test('sync: needs sign-in, versioned writes, size limit; deleting the account keeps the purchase', async () => {
  await hook('transaction.completed', txn(txnId(1)));
  assert.equal((await call('/api/sync')).status, 401);
  const me = await signIn('buyer@example.com');
  const put = (rev, data, headers = { 'x-tt': '1' }) => call('/api/sync', { method: 'PUT', body: JSON.stringify({ rev, data }), headers: { ...me, ...headers } });
  assert.deepEqual((await call('/api/sync', { headers: me })).body, { rev: 0, data: null });
  assert.equal((await put(0, { a: 1 }, {})).status, 403);
  assert.equal((await put(0, { a: 1 })).body.rev, 1);
  assert.equal((await put(1, { a: 2 })).body.rev, 2);
  const stale = await put(1, { a: 3 });
  assert.deepEqual([stale.status, stale.body.data.a], [409, 2]);
  assert.equal((await put(2, { big: 'x'.repeat(300001) })).status, 413);
  assert.equal((await call('/api/account', { method: 'DELETE', headers: { ...me, 'x-tt': '1' } })).status, 200);
  assert.equal((await call('/api/sync', { headers: me })).status, 401);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM progress').get().n, 0);
  assert.equal(rows().length, 1);
});

test('Google sign-in: PKCE round trip, one account per email, bad state and audience rejected', async () => {
  Object.assign(env, { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 's', GOOGLE_TOKEN_URL: 'http://google.test/token' });
  const claims = { aud: 'cid', email: 'Buyer@Example.com', email_verified: true };
  const inner = globalThis.fetch;
  globalThis.fetch = async (u, init) => (String(u).startsWith('http://google.test')
    ? new Response(JSON.stringify({ id_token: `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y` }))
    : inner(u, init));
  const get = (path, cookie = '') => worker.fetch(new Request('https://app.test' + path, { headers: { cookie } }), env);
  const start = await get('/auth/google');
  const to = new URL(start.headers.get('location'));
  assert.equal(to.searchParams.get('redirect_uri'), 'https://app.test/auth/google/callback');
  assert.equal(to.searchParams.get('code_challenge_method'), 'S256');
  const oauth = start.headers.get('set-cookie').split(';')[0];
  const finish = (state) => get(`/auth/google/callback?code=c&state=${state}`, oauth);
  assert.equal((await finish('wrong')).headers.get('location'), '/?auth=error');
  claims.aud = 'other';
  assert.equal((await finish(to.searchParams.get('state'))).headers.get('location'), '/?auth=error');
  claims.aud = 'cid';
  const done = await finish(to.searchParams.get('state'));
  assert.equal(done.headers.get('location'), '/?s=1');
  const session = done.headers.getSetCookie().find((c) => c.startsWith('mo_session=')).split(';')[0];
  await hook('transaction.completed', txn(txnId(1)));
  assert.equal((await call('/api/me', { headers: { cookie: session } })).body.paid, true);
  await signIn('buyer@example.com');
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM users').get().n, 1);
});
