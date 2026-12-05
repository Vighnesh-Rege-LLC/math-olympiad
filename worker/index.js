// Purchase, sign-in and locked content. The static app is served by the assets binding; only /api/* reaches this code.
// Design copied from Chess Tutor.
import paidContent from './paid.json' with { type: 'json' };

const enc = new TextEncoder();
const SESS = 'mo_session';
const OAUTH = 'mo_oauth';
const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const DAY = 864e5;
const MAX_BLOB = 300000;
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const hex = (b) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
const sha = async (s) => b64u(await crypto.subtle.digest('SHA-256', enc.encode(s)));
const json = (o, status = 200, headers = {}) =>
  new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...headers } });
const cookieOf = (req, name) => (req.headers.get('cookie') || '').match(new RegExp('(?:^|; )' + name + '=([^;]*)'))?.[1] || null;
const setCookie = (url, val, maxAge, name = SESS) =>
  `${name}=${val}; Path=/; HttpOnly; SameSite=Lax${url.protocol === 'https:' ? '; Secure' : ''}; Max-Age=${maxAge}`;

const paddleEnv = (env) => (env.PADDLE_ENV === 'live' ? 'live' : 'sandbox');
// The paywall exists only when every part of buying and signing back in is set up. Until then the whole app is open.
export const configured = (env) =>
  !!(env.PADDLE_CLIENT_TOKEN && env.PADDLE_PRICE_ID && env.PADDLE_API_KEY && env.PADDLE_WEBHOOK_SECRET && env.RESEND_API_KEY);
const paddleBase = (env) => env.PADDLE_API_BASE || (paddleEnv(env) === 'live' ? 'https://api.paddle.com' : 'https://sandbox-api.paddle.com');
const paddleGet = (env, path) => fetch(paddleBase(env) + path, { headers: { authorization: 'Bearer ' + env.PADDLE_API_KEY } });
const ours = (env, d) => (d.items || []).some((i) => i.price?.id === env.PADDLE_PRICE_ID);

export async function verifySignature(secret, header, body, now = Date.now()) {
  const ts = (header.match(/(?:^|;)ts=(\d+)/) || [])[1];
  const sigs = [...header.matchAll(/(?:^|;)h1=([0-9a-f]+)/g)].map((m) => m[1]);
  if (!secret || !ts || !sigs.length || Math.abs(now / 1000 - ts) > 300) return false;
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const want = hex(await crypto.subtle.sign('HMAC', key, enc.encode(ts + ':' + body)));
  return sigs.some((s) => s.length === want.length && [...s].reduce((a, c, i) => a | (c.charCodeAt(0) ^ want.charCodeAt(i)), 0) === 0);
}

// The owner (secret OWNER_EMAIL) can sign in without buying, read the admin page and preview either state.
const isOwner = (env, email) => !!env.OWNER_EMAIL && String(email || '').toLowerCase() === env.OWNER_EMAIL.toLowerCase();

const googleOn = (env) => !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
const signInOn = (env) => !!env.RESEND_API_KEY || googleOn(env);

// One account per email, whichever way it signed in. Returns the session token.
async function startSession(env, email) {
  const now = Date.now();
  const uid = await sha(email);
  const token = b64u(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
    env.DB.prepare('INSERT INTO users(id,email,created_at) VALUES(?,?,?) ON CONFLICT(id) DO NOTHING').bind(uid, email, now),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at<?').bind(now),
    env.DB.prepare('INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)').bind(await sha(token), uid, now + 90 * DAY),
  ]);
  return token;
}

// Google sign-in: OAuth code flow with PKCE, as in Chess Tutor.
async function googleStart(env, url) {
  const state = b64u(crypto.getRandomValues(new Uint8Array(16)));
  const verifier = b64u(crypto.getRandomValues(new Uint8Array(32)));
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: url.origin + '/auth/google/callback', response_type: 'code', scope: 'openid email',
    state, code_challenge: await sha(verifier), code_challenge_method: 'S256', prompt: 'select_account',
  });
  return new Response(null, { status: 302, headers: { location: (env.GOOGLE_AUTH_URL || GOOGLE_AUTH) + '?' + q, 'set-cookie': setCookie(url, state + '.' + verifier, 600, OAUTH), 'cache-control': 'no-store' } });
}
async function googleCallback(req, env, url) {
  const back = (query, cookies) => {
    const h = new Headers({ location: '/?' + query, 'cache-control': 'no-store' });
    for (const c of [setCookie(url, '', 0, OAUTH), ...cookies]) h.append('set-cookie', c);
    return new Response(null, { status: 302, headers: h });
  };
  const [state, verifier] = (cookieOf(req, OAUTH) || '').split('.');
  const code = url.searchParams.get('code');
  if (!state || !verifier || !code || url.searchParams.get('state') !== state) return back('auth=error', []);
  try {
    const r = await fetch(env.GOOGLE_TOKEN_URL || GOOGLE_TOKEN, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: url.origin + '/auth/google/callback', grant_type: 'authorization_code', code_verifier: verifier }),
    });
    if (!r.ok) return back('auth=error', []);
    // the id_token comes straight from Google's token endpoint over TLS, so its claims need no signature check (OIDC core 3.1.3.7)
    const part = (await r.json()).id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    const c = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(part), (x) => x.charCodeAt(0))));
    if (c.aud !== env.GOOGLE_CLIENT_ID || !c.email || c.email_verified === false) return back('auth=error', []);
    return back('s=1', [setCookie(url, await startSession(env, String(c.email).toLowerCase()), 90 * 86400)]);
  } catch {
    return back('auth=error', []);
  }
}

async function userOf(req, env) {
  const t = cookieOf(req, SESS);
  if (!t) return null;
  return env.DB.prepare('SELECT u.id,u.email FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at>?')
    .bind(await sha(t), Date.now()).first();
}
const hasPaidEmail = async (env, email) =>
  !!(await env.DB.prepare("SELECT 1 x FROM purchases WHERE email=? AND env=? AND status='paid' LIMIT 1").bind(email.toLowerCase(), paddleEnv(env)).first());

// Records a completed transaction (webhook payload or API fetch). Returns a Response on failure, null when recorded or already known.
async function recordPurchase(env, d) {
  let email = d.customer?.email;
  if (!email && d.customer_id) {
    const r = await paddleGet(env, '/customers/' + encodeURIComponent(d.customer_id));
    if (!r.ok) return json({ error: 'customer lookup failed' }, 502); // Paddle retries on non-2xx
    email = (await r.json()).data?.email;
  }
  if (!email) return json({ error: 'no email' }, 502);
  const mail = String(email).toLowerCase();
  const ins = await env.DB.prepare('INSERT INTO purchases(txn_id,email,env,customer_id,status,amount,currency,created_at) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(txn_id) DO NOTHING')
    .bind(d.id, mail, paddleEnv(env), d.customer_id || null, 'paid', d.details?.totals?.total || null, d.currency_code || null, Date.now()).run();
  // the payer gets a sign-in code straight away; best effort, and never past the daily cap
  if (ins.meta.changes && (await sentToday(env)) < dailyCap(env)) await sendCode(env, mail, '').catch(() => {});
  return null;
}

// Called by the app right after Paddle reports a payment, so access does not wait for the webhook.
// Only what Paddle's API says about the transaction counts, never the caller.
async function claim(req, env) {
  const b = await req.json().catch(() => null);
  const id = String(b?.txn || '');
  if (!/^txn_[0-9a-z]{20,40}$/.test(id)) return json({ error: 'bad id' }, 400);
  const r = await paddleGet(env, '/transactions/' + id);
  if (r.status === 404) return json({ state: 'unknown' });
  if (!r.ok) return json({ error: 'lookup failed' }, 502);
  const d = (await r.json()).data || {};
  if (!ours(env, d)) return json({ state: 'unknown' });
  if (d.status !== 'completed') return json({ state: 'pending' });
  const bad = await recordPurchase(env, d);
  if (bad) return bad;
  const row = await env.DB.prepare('SELECT status FROM purchases WHERE txn_id=?').bind(id).first();
  return json({ state: row.status === 'paid' ? 'paid' : 'unknown' });
}

async function webhook(req, env) {
  const body = await req.text();
  if (!(await verifySignature(env.PADDLE_WEBHOOK_SECRET, req.headers.get('paddle-signature') || '', body))) return json({ error: 'bad signature' }, 401);
  let ev;
  try { ev = JSON.parse(body); } catch { return json({ error: 'bad json' }, 400); }
  const d = ev.data || {};
  if (ev.event_type === 'transaction.completed') {
    if (!ours(env, d)) return json({ ok: true, ignored: 'other product' });
    return (await recordPurchase(env, d)) || json({ ok: true });
  }
  if (ev.event_type === 'adjustment.created' || ev.event_type === 'adjustment.updated') {
    if (['refund', 'chargeback'].includes(d.action) && d.status === 'approved' && d.transaction_id) {
      // A refund can arrive before the sale: keep a refunded row so a late "completed" cannot unlock it.
      const now = Date.now();
      await env.DB.prepare("INSERT INTO purchases(txn_id,email,env,status,created_at,refunded_at) VALUES(?,'',?,'refunded',?,?) ON CONFLICT(txn_id) DO UPDATE SET status='refunded',refunded_at=excluded.refunded_at")
        .bind(d.transaction_id, paddleEnv(env), now, now).run();
    }
    return json({ ok: true });
  }
  return json({ ok: true, ignored: ev.event_type || true });
}

// The Resend account is shared with other apps, so this one limits itself.
const dailyCap = (env) => Number(env.CODE_DAILY_CAP || 20);
const sentToday = async (env) => (await env.DB.prepare('SELECT COUNT(*) n FROM login_codes WHERE created_at>?').bind(Date.now() - DAY).first()).n;

async function sendCode(env, email, ip) {
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM login_codes WHERE created_at<?').bind(now - DAY), // used codes stay a day so they count
    env.DB.prepare('INSERT INTO login_codes(email,ip,code_hash,expires_at,created_at) VALUES(?,?,?,?,?)').bind(email, ip || null, await sha(email + ':' + code), now + 10 * 60e3, now),
  ]);
  const r = await fetch(env.RESEND_API_URL || 'https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: 'Bearer ' + env.RESEND_API_KEY, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: env.MAIL_FROM, to: [email], subject: `Your Math Olympiad code: ${code}`,
      text: `Your Math Olympiad sign-in code is ${code}.\n\nIt works for 10 minutes. If you did not ask for it, you can ignore this email.`,
    }),
  });
  return r.ok;
}

async function codeRequest(req, env) {
  const b = await req.json().catch(() => null);
  const email = String(b?.email || '').trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return json({ error: 'bad email' }, 400);
  const ip = req.headers.get('cf-connecting-ip') || '';
  const now = Date.now();
  const day = await env.DB.prepare("SELECT SUM(ip=? AND ip<>'') i, COUNT(*) d FROM login_codes WHERE created_at>?").bind(ip, now - DAY).first();
  const hour = await env.DB.prepare('SELECT COUNT(*) n FROM login_codes WHERE email=? AND created_at>?').bind(email, now - 3600e3).first();
  const owner = isOwner(env, email); // other people's sign-ups must not be able to use up the owner's code
  if (hour.n >= 5 || (!owner && ((day.i || 0) >= 20 || day.d >= dailyCap(env)))) return json({ error: 'too many' }, 429);
  // always answer ok, so the response never reveals whether an email has bought
  if ((owner || (await hasPaidEmail(env, email))) && !(await sendCode(env, email, ip))) return json({ error: 'send failed' }, 502);
  return json({ ok: true });
}

async function codeVerify(req, env, url) {
  const b = await req.json().catch(() => null);
  const email = String(b?.email || '').trim().toLowerCase();
  const code = String(b?.code || '').replace(/\D/g, '');
  const bad = () => json({ error: 'bad code' }, 400);
  if (!EMAIL_RE.test(email) || code.length !== 6) return bad();
  const row = await env.DB.prepare('SELECT id,code_hash,attempts FROM login_codes WHERE email=? AND expires_at>? ORDER BY id DESC LIMIT 1').bind(email, Date.now()).first();
  if (!row || row.attempts >= 5) return bad();
  if (row.code_hash !== (await sha(email + ':' + code))) {
    await env.DB.prepare('UPDATE login_codes SET attempts=attempts+1 WHERE id=?').bind(row.id).run();
    return bad();
  }
  await env.DB.prepare('UPDATE login_codes SET expires_at=0 WHERE email=?').bind(email).run();
  const token = await startSession(env, email);
  return json({ ok: true }, 200, { 'set-cookie': setCookie(url, token, 90 * 86400) });
}

// One progress blob per account. A write must name the revision it was based on.
async function sync(req, env, user) {
  const read = () => env.DB.prepare('SELECT rev,data FROM progress WHERE user_id=?').bind(user.id).first();
  const shape = (row) => ({ rev: row?.rev ?? 0, data: row ? JSON.parse(row.data) : null });
  if (req.method === 'GET') return json(shape(await read()));
  const text = await req.text();
  if (text.length > MAX_BLOB) return json({ error: 'too large' }, 413);
  let b;
  try { b = JSON.parse(text); } catch { return json({ error: 'bad json' }, 400); }
  if (!b || typeof b.rev !== 'number' || !b.data || typeof b.data !== 'object') return json({ error: 'bad body' }, 400);
  const data = JSON.stringify(b.data);
  const res = b.rev === 0
    ? await env.DB.prepare('INSERT INTO progress(user_id,rev,data,updated_at) VALUES(?,1,?,?) ON CONFLICT(user_id) DO NOTHING').bind(user.id, data, Date.now()).run()
    : await env.DB.prepare('UPDATE progress SET rev=rev+1,data=?,updated_at=? WHERE user_id=? AND rev=?').bind(data, Date.now(), user.id, b.rev).run();
  return res.meta.changes ? json({ rev: b.rev + 1 }) : json({ error: 'conflict', ...shape(await read()) }, 409);
}

async function adminSummary(env) {
  const { results } = await env.DB.prepare('SELECT txn_id,email,env,status,amount,currency,created_at,refunded_at FROM purchases ORDER BY created_at DESC LIMIT 100').all();
  const setup = Object.fromEntries(['PADDLE_PRICE_ID', 'PADDLE_CLIENT_TOKEN', 'PADDLE_API_KEY', 'PADDLE_WEBHOOK_SECRET', 'RESEND_API_KEY'].map((k) => [k, !!env[k]]));
  return json({ paywall: configured(env), env: paddleEnv(env), setup, purchases: results });
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const p = url.pathname;
    if (p.startsWith('/auth/')) {
      if (!googleOn(env)) return json({ error: 'not configured' }, 503);
      if (req.method === 'GET' && p === '/auth/google') return googleStart(env, url);
      if (req.method === 'GET' && p === '/auth/google/callback') return googleCallback(req, env, url);
      return json({ error: 'not found' }, 404);
    }
    if (!p.startsWith('/api/')) return env.ASSETS.fetch(req);
    const on = configured(env);
    const mail = !!env.RESEND_API_KEY;
    const signed = signInOn(env); // sign-in works as soon as Google or email does, even before buying is set up
    if (p === '/api/sync' || p === '/api/account') {
      const user = signed ? await userOf(req, env) : null;
      if (!user) return json({ error: 'unauthorized' }, 401);
      if (req.method !== 'GET' && req.headers.get('x-tt') !== '1') return json({ error: 'forbidden' }, 403);
      if (p === '/api/sync' && (req.method === 'GET' || req.method === 'PUT')) return sync(req, env, user);
      if (p === '/api/account' && req.method === 'DELETE') {
        // purchases stay: they are the record of the sale and its refund state
        await env.DB.batch(['DELETE FROM progress WHERE user_id=?', 'DELETE FROM sessions WHERE user_id=?', 'DELETE FROM users WHERE id=?'].map((q) => env.DB.prepare(q).bind(user.id)));
        return json({ ok: true }, 200, { 'set-cookie': setCookie(url, '', 0) });
      }
      return json({ error: 'not found' }, 404);
    }
    if (req.method === 'GET') {
      const user = signed ? await userOf(req, env) : null;
      const owner = !!user && isOwner(env, user.email);
      if (p === '/api/admin') return owner ? adminSummary(env) : json({ error: 'not found' }, 404);
      if (p !== '/api/me' && p !== '/api/full') return json({ error: 'not found' }, 404);
      const paid = on && !!user && (await hasPaidEmail(env, user.email));
      const access = !on || paid;
      if (p === '/api/full') return access || owner ? json(paidContent) : json({ error: 'locked' }, 403);
      return json({
        user: user ? { email: user.email } : null, owner, google: googleOn(env), emailCode: mail, paid, access, version: paidContent.v,
        paddle: on ? { token: env.PADDLE_CLIENT_TOKEN, price: env.PADDLE_PRICE_ID, env: paddleEnv(env), label: env.PRICE_LABEL } : null,
      });
    }
    if (req.method !== 'POST') return json({ error: 'not found' }, 404);
    const buying = p.startsWith('/api/paddle/');
    if (buying ? !on : p === '/api/auth/logout' ? !signed : !mail) return json({ error: 'not configured' }, 503);
    if (p === '/api/paddle/webhook') return webhook(req, env);
    // state-changing calls need the custom header, which a cross-site form cannot send
    if (req.headers.get('x-tt') !== '1') return json({ error: 'forbidden' }, 403);
    if (p === '/api/paddle/claim') return claim(req, env);
    if (p === '/api/auth/code') return codeRequest(req, env);
    if (p === '/api/auth/verify') return codeVerify(req, env, url);
    if (p === '/api/auth/logout') {
      const t = cookieOf(req, SESS);
      if (t) await env.DB.prepare('DELETE FROM sessions WHERE token_hash=?').bind(await sha(t)).run();
      return json({ ok: true }, 200, { 'set-cookie': setCookie(url, '', 0) });
    }
    return json({ error: 'not found' }, 404);
  },
};
