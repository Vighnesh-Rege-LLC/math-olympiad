// Purchase and sign-in sheets, and the locked content. The server alone decides access (/api/me);
// nothing here stores or syncs a "paid" flag. Paid content is cached for offline use and dropped as soon as the server says no.
const FULL = 'olympiad-tutor:full';
const PENDING = 'olympiad-tutor:pending';
const TRIES = 20;
const MODE = 'olympiad-tutor:mode'; // owner's preview switch, set on /admin: 'free' or 'paid'

const read = (k) => {
  try { return JSON.parse(localStorage.getItem(k)); } catch { return null; }
};
const write = (k, v) => {
  try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch {}
};
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const post = (path, body) =>
  fetch(path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-tt': '1' }, body: JSON.stringify(body || {}) });

export function createPay({ onChange, onUser }) {
  let me = null;
  let full = read(FULL);
  let state = '';
  let paddleReady = null;
  let run = 0;
  let syncText = '';

  // what this browser shows: the real state, unless the owner is previewing the other one
  const mode = () => read(MODE);
  const view = () => {
    if (mode() === 'free') return null;
    if (mode() === 'paid' || !me) return full;
    return me.access ? full : null; // the owner holds the content even when not a buyer
  };

  async function refresh() {
    if (!navigator.onLine) return null; // offline: keep what is cached
    try {
      const r = await fetch('/api/me', { credentials: 'same-origin', cache: 'no-store' });
      if (!r.ok) return null;
      const next = await r.json();
      let got = null;
      const may = next.access || next.owner;
      if (may && full?.v === next.version) got = full;
      else if (may) {
        const f = await fetch('/api/full', { credentials: 'same-origin', cache: 'no-store' });
        got = f.ok ? await f.json() : full;
      }
      me = next;
      if (!me.owner) write(MODE, null);
      full = got;
      write(FULL, full);
      if (me.paid) write(PENDING, null);
      const key = JSON.stringify([!!view(), !!me.paddle, me.paid, me.user?.email, mode()]);
      const changed = key !== state;
      state = key;
      onChange(view(), changed);
      onUser(me.user?.email || null);
      return me;
    } catch {
      return null; // offline: keep what is cached
    }
  }
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && refresh());

  window.addEventListener('online', refresh);

  const locked = () => {
    if (me?.owner && mode()) return mode() === 'free';
    return !!me?.paddle && !me.paid;
  };

  // ---- sheets
  function close() {
    run += 1;
    document.querySelectorAll('.dim, .sheet').forEach((e) => e.remove());
    document.removeEventListener('keydown', onKey);
  }
  const onKey = (e) => e.key === 'Escape' && close();
  function sheet(name, html, { sticky = false } = {}) {
    close();
    const dim = document.createElement('div');
    dim.className = 'dim';
    const el = document.createElement('div');
    el.className = 'sheet';
    el.dataset.sheet = name;
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.innerHTML = html;
    if (!sticky) {
      dim.onclick = close;
      document.addEventListener('keydown', onKey);
    }
    document.body.append(dim, el);
    el.querySelector('[data-close]')?.addEventListener('click', close);
    return el;
  }
  const on = (el, act, fn) => el.querySelector(`[data-act="${act}"]`)?.addEventListener('click', fn);
  const later = '<button class="linkbtn" data-close type="button">Not now</button>';
  const ref = (txn) => (txn ? `<p class="fine">Reference: ${esc(txn)}</p>` : '');

  function openUnlock() {
    if (!me?.paddle) return void sheet('unset', `<h2>Buying is not set up yet</h2>${later}`);
    const el = sheet('unlock', `<h2>Unlock everything</h2>
      <p>All technique chapters and every problem.</p>
      <p><span class="price">${esc(me.paddle.label)}</span> one time</p>
      <button class="btn primary" data-act="pay" type="button">Continue to payment</button>
      <button class="linkbtn" data-act="signin" type="button">Already bought? Sign in</button>
      <p class="fine">By buying you accept the <a href="/terms" target="_blank" rel="noopener">terms</a>. <a href="/refund" target="_blank" rel="noopener">Refund within 14 days</a>. <a href="/privacy" target="_blank" rel="noopener">Privacy</a></p>`);
    on(el, 'pay', checkout);
    on(el, 'signin', () => signIn(''));
  }

  function loadPaddle() {
    paddleReady ||= new Promise((ok, no) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.paddle.com/paddle/v2/paddle.js';
      s.onload = () => {
        try {
          if (me.paddle.env === 'sandbox') window.Paddle.Environment.set('sandbox');
          window.Paddle.Initialize({ token: me.paddle.token, eventCallback: onPaddle });
          ok();
        } catch (e) { no(e); }
      };
      s.onerror = no;
      document.head.append(s);
    }).catch((e) => {
      paddleReady = null;
      throw e;
    });
    return paddleReady;
  }

  async function checkout() {
    try {
      await loadPaddle();
      close();
      const o = { items: [{ priceId: me.paddle.price, quantity: 1 }], settings: { displayMode: 'overlay', theme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light' } };
      if (me.user) o.customer = { email: me.user.email };
      window.Paddle.Checkout.open(o);
    } catch {
      checkoutError();
    }
  }
  const closeOverlay = () => {
    try { window.Paddle.Checkout.close(); } catch {}
  };
  function onPaddle(e) {
    if (e?.name === 'checkout.completed') {
      const d = e.data || {};
      const p = { txn: d.transaction_id || null, email: d.customer?.email?.toLowerCase() || null };
      write(PENDING, p);
      closeOverlay();
      confirm(p);
    } else if (e?.name === 'checkout.error') {
      closeOverlay();
      checkoutError();
    }
  }
  function checkoutError() {
    const el = sheet('error', `<h2>Checkout did not work</h2><p>Nothing has been charged. Please try again.</p>
      <button class="btn primary" data-act="retry" type="button">Try again</button>${later}`);
    on(el, 'retry', checkout);
  }

  async function confirm({ txn, email }) {
    sheet('waiting', '<div class="spin" aria-hidden="true"></div><h2>Confirming your payment</h2><p>This usually takes a few seconds.</p>', { sticky: true });
    const mine = run;
    for (let i = 0; txn && i < TRIES && mine === run; i++) {
      let paid = false;
      try {
        const r = await post('/api/paddle/claim', { txn });
        paid = r.ok && (await r.json()).state === 'paid';
      } catch {}
      if (mine !== run) return;
      if (paid) {
        write(MODE, null); // a real purchase ends any preview
        const now = await refresh();
        if (mine !== run) return;
        if (now?.paid) return done();
        if (now?.user && email && now.user.email !== email) return wrongEmail(now.user.email, email, txn);
        if (email) {
          write(PENDING, null);
          return codeSheet(email, true);
        }
        return signIn('');
      }
      await new Promise((r) => setTimeout(r, window.PAY_POLL_MS || 1500));
    }
    if (mine === run) notConfirmed({ txn, email });
  }
  function done() {
    write(PENDING, null);
    const el = sheet('done', '<h2>Unlocked</h2><p>Sign in with the same email on any device.</p><button class="btn primary" data-close type="button">Continue</button>');
    el.querySelector('button').focus();
  }
  function notConfirmed(p) {
    const el = sheet('unconfirmed', `<h2>Not confirmed yet</h2><p>If you paid, your payment is not lost. Paddle emails you a receipt.</p>
      <button class="btn primary" data-act="retry" type="button">Try again</button>
      <button class="btn" data-act="signin" type="button">Sign in with the payment email</button>
      <button class="linkbtn" data-close type="button">Close</button>${ref(p.txn)}`);
    on(el, 'retry', () => confirm(p));
    on(el, 'signin', () => signIn(p.email || ''));
  }
  function wrongEmail(have, paidWith, txn) {
    const el = sheet('wrongemail', `<h2>Paid with a different email</h2>
      <p>You paid with <b>${esc(paidWith)}</b> but are signed in as <b>${esc(have)}</b>. Sign in with the payment email to unlock.</p>
      <button class="btn primary" data-act="code" type="button">Email a code to ${esc(paidWith)}</button>${googleButton()}${later}${ref(txn)}`);
    on(el, 'code', () => requestCode(paidWith, el));
  }

  const failText = (status) => (status === 429 ? 'Too many tries. Wait a little.' : 'Could not send the code. Try again.');
  async function requestCode(email, el) {
    let status = 0;
    try { status = (await post('/api/auth/code', { email })).status; } catch {}
    if (status === 200) return codeSheet(email);
    let err = el.querySelector('.err');
    if (!err) el.append((err = Object.assign(document.createElement('p'), { className: 'err' })));
    err.textContent = failText(status);
  }
  const googleButton = () => (me?.google ? '<a class="btn google" href="/auth/google">Continue with Google</a>' : '');
  function signIn(email) {
    if (me && !me.emailCode) return void sheet('signin', `<h2>Sign in</h2>${googleButton()}${later}`);
    const el = sheet('signin', `<h2>Sign in</h2>${googleButton()}<p>${me?.google ? 'Or get a code at' : 'Use'} the email you paid with.</p>
      <form novalidate><input type="email" autocomplete="email" inputmode="email" placeholder="you@example.com" aria-label="Email" value="${esc(email)}">
      <p class="err" role="status"></p><button class="btn primary">Send code</button></form>${later}`);
    el.querySelector('form').onsubmit = (ev) => {
      ev.preventDefault();
      const a = el.querySelector('input').value.trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(a)) el.querySelector('.err').textContent = 'Enter a valid email.';
      else requestCode(a, el);
    };
  }
  function codeSheet(email, justPaid = false) {
    const el = sheet('code', `<h2>${justPaid ? 'Payment received' : 'Check your email'}</h2>
      <p>${justPaid ? 'To unlock, enter the 6-digit code sent to' : 'If there is a purchase, a 6-digit code is on its way to'} <b>${esc(email)}</b>.</p>
      <form novalidate><input inputmode="numeric" autocomplete="one-time-code" maxlength="6" aria-label="6-digit code">
      <p class="err" role="status"></p><button class="btn primary">Verify</button></form>
      <button class="linkbtn" data-act="again" type="button">Send again</button>${later}`);
    el.querySelector('form').onsubmit = async (ev) => {
      ev.preventDefault();
      const err = el.querySelector('.err');
      try {
        const r = await post('/api/auth/verify', { email, code: el.querySelector('input').value });
        if (!r.ok) return (err.textContent = 'That code did not work.');
        const now = await refresh();
        now?.paid ? done() : close();
      } catch {
        err.textContent = 'Could not reach the server.';
      }
    };
    on(el, 'again', () => requestCode(email, el));
  }

  async function signOut() {
    try { await post('/api/auth/logout'); } catch { return; }
    await refresh();
  }
  function accountEl() {
    if (!me?.paddle && !me?.user && !me?.google) return null;
    const box = document.createElement('div');
    box.className = 'account';
    box.innerHTML = me.user
      ? `<span>${esc(me.user.email)}</span><span class="syncstate" role="status">${esc(syncText)}</span>${me.owner ? `<a class="linkbtn" href="/admin">Admin${mode() ? ` · viewing as ${mode()}` : ''}</a>` : ''}<button class="linkbtn" type="button">Sign out</button>`
      : '<button class="linkbtn" type="button">Sign in</button>';
    box.querySelector('button').onclick = me.user ? signOut : () => signIn('');
    if (me.user) {
      const del = Object.assign(document.createElement('button'), { className: 'linkbtn', type: 'button', textContent: 'Delete account' });
      del.dataset.act = 'delete';
      del.onclick = async () => {
        if (del.textContent === 'Delete account') return void (del.textContent = 'Tap again to delete');
        try {
          await fetch('/api/account', { method: 'DELETE', credentials: 'same-origin', headers: { 'x-tt': '1' } });
        } catch {
          return;
        }
        await refresh();
      };
      box.append(del);
    }
    return box;
  }
  // a payment that was still unconfirmed when the page closed
  function resume() {
    const q = new URLSearchParams(location.search);
    if (q.has('s') || q.has('auth')) {
      history.replaceState(history.state, '', location.pathname + location.hash);
      if (q.get('auth') === 'error') {
        sheet('authfail', `<h2>Sign-in did not work</h2><a class="btn primary google" href="/auth/google">Try Google again</a>${later}`);
        return;
      }
    }
    const p = read(PENDING);
    if (p && me?.paddle && !me.paid) confirm(p);
  }

  function syncStatus(text) {
    syncText = text;
    document.querySelectorAll('.syncstate').forEach((e) => (e.textContent = text));
  }

  return { syncStatus, refresh, resume, openUnlock, locked, accountEl, cached: view };
}
