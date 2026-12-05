// Owner page: preview the free or paid app on this browser, and see setup state and purchases.
const M = document.getElementById('m');
const MODE = 'olympiad-tutor:mode';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const post = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-tt': '1' }, body: JSON.stringify(body) });
const getMode = () => { try { return JSON.parse(localStorage.getItem(MODE)) || 'actual'; } catch { return 'actual'; } };
const setMode = (v) => { try { v === 'actual' ? localStorage.removeItem(MODE) : localStorage.setItem(MODE, JSON.stringify(v)); } catch {} };

function signIn(email, me) {
  M.innerHTML = `<h1>Admin</h1>${!email && me?.google ? '<a class="btn" href="/auth/google">Continue with Google</a>' : ''}<form novalidate>${email
    ? `<p class="mut">If this is the owner address, a code is on its way to ${esc(email)}.</p><input inputmode="numeric" autocomplete="one-time-code" maxlength="6" aria-label="6-digit code">`
    : '<input type="email" autocomplete="email" aria-label="Email" placeholder="you@example.com">'}
    <button class="btn primary">${email ? 'Verify' : 'Send code'}</button><p class="mut" role="status"></p></form>`;
  M.querySelector('form').onsubmit = async (ev) => {
    ev.preventDefault();
    const v = M.querySelector('input').value.trim().toLowerCase();
    const say = (t) => (M.querySelector('[role="status"]').textContent = t);
    const r = await (email ? post('/api/auth/verify', { email, code: v }) : post('/api/auth/code', { email: v })).catch(() => null);
    if (!r?.ok) return say(r?.status === 503 ? 'Email sign-in is not set up yet.' : r?.status === 429 ? 'Too many tries. Wait a little.' : 'That did not work.');
    email ? load() : signIn(v, me);
  };
}

async function load() {
  const me = await fetch('/api/me', { cache: 'no-store' }).then((r) => r.json()).catch(() => null);
  if (!me) return (M.innerHTML = '<h1>Admin</h1><p class="mut">Could not reach the server.</p>');
  if (!me.user) return signIn('', me);
  if (!me.owner) return (M.innerHTML = '<h1>Not found</h1><p><a href="/">Open the app</a></p>');
  const d = await fetch('/api/admin', { cache: 'no-store' }).then((r) => r.json());
  const day = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  const draw = () => {
    const m = getMode();
    M.innerHTML = `<h1>Admin</h1>
      <div class="card"><b>View the app as</b><div class="modes">${[['actual', 'Actual'], ['free', 'Free'], ['paid', 'Paid']].map(([v, l]) => `<button class="btn" data-m="${v}" aria-pressed="${m === v}">${l}</button>`).join('')}</div>
        <span class="mut">This browser only. Actual: ${!d.paywall ? 'paywall off, everything open' : me.paid ? 'purchased' : 'not purchased'}.</span><a href="/">Open the app</a></div>
      <h2>Setup · ${esc(d.env)}</h2>
      <div class="card">${Object.entries(d.setup).map(([k, ok]) => `<span>${ok ? '✓' : '✗'} ${k}</span>`).join('')}</div>
      <h2>Purchases · ${d.purchases.length}</h2>
      ${d.purchases.map((p) => `<div class="card"><b>${esc(p.email || 'refund before sale')}</b><span class="mut">${esc(p.status)} · ${esc(p.env)} · ${p.amount ? (p.amount / 100).toFixed(2) + ' ' + esc(p.currency || '') + ' · ' : ''}${day(p.created_at)}<br>${esc(p.txn_id)}</span></div>`).join('') || '<p class="mut">None yet.</p>'}`;
    M.querySelectorAll('[data-m]').forEach((b) => (b.onclick = () => (setMode(b.dataset.m), draw())));
  };
  draw();
}
load();
