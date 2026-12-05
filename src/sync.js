// Progress sync for signed-in accounts (design copied from Chess Tutor): one blob per account, merged on each sync.
// Only the keys below travel. Written work stays on the device, and nothing about payment is ever included.
const KEYS = ['seq', 'level', 'knob', 'knobAt', 'cue', 'p', 't'];

const pick = (s) => JSON.parse(JSON.stringify(Object.fromEntries(KEYS.filter((k) => s[k] !== undefined).map((k) => [k, s[k]]))));
const stable = (v) =>
  v && typeof v === 'object'
    ? Array.isArray(v) ? `[${v.map(stable)}]` : `{${Object.keys(v).sort().map((k) => k + ':' + stable(v[k]))}}`
    : JSON.stringify(v);
const lastAt = (d) => Math.max(0, ...Object.values(d.p || {}).map((r) => r.at || 0));

// Retired stays retired; otherwise the latest rating of each problem wins. Ratings and level come from the
// side used most recently. Return queues count in "problems rated", so the older side's are shifted forward.
export function mergeData(a, b) {
  if (!b) return a;
  const [newer, older] = lastAt(a) >= lastAt(b) ? [a, b] : [b, a];
  const seq = Math.max(a.seq || 0, b.seq || 0);
  const shift = (d, n) => (n == null ? n : n + seq - (d.seq || 0));

  const p = {};
  for (const id of new Set([...Object.keys(a.p || {}), ...Object.keys(b.p || {})])) {
    const x = newer.p?.[id];
    const y = older.p?.[id];
    const [rec, from] = !y || (x && (x.status === 'retired' || (y.status !== 'retired' && x.at >= y.at))) ? [x, newer] : [y, older];
    p[id] = { ...rec, seen: Math.max(x?.seen || 0, y?.seen || 0), due: shift(from, rec.due) };
  }
  const t = {};
  for (const id of new Set([...Object.keys(a.t || {}), ...Object.keys(b.t || {})])) {
    const x = newer.t?.[id];
    const y = older.t?.[id];
    const [rec, from] = x ? [x, newer] : [y, older];
    t[id] = { skill: rec.skill, last: shift(from, rec.last), seen: [...new Set([...(x?.seen || []), ...(y?.seen || [])])].sort() };
  }
  const dial = (a.knobAt || 0) >= (b.knobAt || 0) ? a : b;
  return { seq, level: newer.level, knob: dial.knob, knobAt: dial.knobAt || 0, cue: !!(a.cue && b.cue), p, t };
}

export function createSync({ state, apply, status }) {
  let on = false;
  let busy = false;
  let again = false;
  let timer = null;
  let sent = '';

  async function now() {
    if (!on) return;
    if (busy) return void (again = true);
    clearTimeout(timer);
    timer = null;
    busy = true;
    try {
      let ok = false;
      for (let i = 0; i < 3 && !ok; i++) {
        const g = await fetch('/api/sync', { credentials: 'same-origin', cache: 'no-store' });
        if (g.status === 401) return void (on = false);
        if (!g.ok) throw new Error();
        const { rev, data } = await g.json();
        const local = pick(state());
        const merged = mergeData(local, data);
        if (stable(merged) !== stable(local)) apply(merged);
        if (!data || stable(merged) !== stable(data)) {
          const put = await fetch('/api/sync', { method: 'PUT', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-tt': '1' }, body: JSON.stringify({ rev, data: merged }) });
          if (put.status === 409) continue; // another device wrote first: merge again
          if (!put.ok) throw new Error();
        }
        sent = stable(merged);
        ok = true;
      }
      status(ok ? 'Synced' : 'Will sync later');
    } catch {
      status('Will sync when online');
    } finally {
      busy = false;
      if (again) {
        again = false;
        queue();
      }
    }
  }
  function queue() {
    if (!on || stable(pick(state())) === sent) return;
    clearTimeout(timer);
    timer = setTimeout(now, 2000);
  }
  window.addEventListener('online', now);
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && timer && now());

  return {
    queue,
    // called whenever the server has said who is signed in
    user(email) {
      on = !!email;
      if (on) now();
      else sent = '';
    },
  };
}
