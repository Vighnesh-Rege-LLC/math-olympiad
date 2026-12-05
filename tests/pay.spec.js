import { test, expect } from '@playwright/test';
import { startApp, d1 } from '../scripts/app-server.mjs';
import { mocks, testEnv, sign, txn, txnId } from '../test/mocks.mjs';

test.describe.configure({ mode: 'serial' });
test.use({ serviceWorkers: 'block' });

let app;
let m;
let env;
test.beforeEach(async ({ page }) => {
  m = mocks();
  m.install();
  env = testEnv(await d1());
  app = await startApp(env);
  // stand-in for Paddle.js: the test fires the checkout events itself
  await page.route('https://cdn.paddle.com/**', (r) => r.fulfill({ contentType: 'text/javascript', body: `
    window.Paddle={Environment:{set(){}},Initialize(o){window.paddleEvent=o.eventCallback},Checkout:{open(o){window.opened=o},close(){}}};` }));
  await page.addInitScript(() => (window.PAY_POLL_MS = 20));
});
test.afterEach(async () => {
  await app.close();
  m.restore();
});

const sheet = (page, name) => page.locator(`.sheet[data-sheet="${name}"]`);
const startCheckout = async (page) => {
  await page.goto(app.url + '/#/techniques');
  await page.locator('.head [data-unlock]').click();
  await expect(sheet(page, 'unlock')).toContainText('$9');
  await page.locator('[data-act="pay"]').click();
  await page.waitForFunction(() => window.opened);
};
const complete = (page, n, email) =>
  page.evaluate(([id, e]) => window.paddleEvent({ name: 'checkout.completed', data: { transaction_id: id, customer: { email: e } } }), [txnId(n), email]);
const webhook = (event_type, data) => {
  const body = JSON.stringify({ event_type, data });
  return fetch(app.url + '/api/paddle/webhook', { method: 'POST', body, headers: { 'paddle-signature': sign(body) } });
};
const enterCode = async (page) => {
  await expect(sheet(page, 'code')).toBeVisible();
  await page.locator('.sheet input').fill(m.mail.at(-1).code);
  await page.locator('.sheet form button').click();
};

test('locked, buy, code, unlocked; refund relocks when the tab returns', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(app.url + '/#/t/pigeonhole');
  await expect(page.locator('.locked')).toBeVisible();
  await expect(page.locator('.sec')).toHaveCount(0);

  await startCheckout(page);
  await complete(page, 1, 'buyer@example.com');
  await expect(sheet(page, 'waiting')).toBeVisible();
  m.txns.set(txnId(1), txn(txnId(1)));
  await expect(sheet(page, 'code')).toContainText('buyer@example.com');
  await enterCode(page);
  await expect(sheet(page, 'done')).toBeVisible();
  await page.locator('.sheet [data-close]').click();
  await expect(page.locator('.tile .lock')).toHaveCount(0);
  await page.goto(app.url + '/#/t/pigeonhole');
  await expect(page.locator('.sec').first()).toBeVisible();

  await webhook('adjustment.updated', { action: 'refund', status: 'approved', transaction_id: txnId(1) });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.locator('.locked')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('olympiad-tutor:full'))).toBeNull();
  expect(errors).toEqual([]);
});

test('not confirmed, then retry succeeds', async ({ page }) => {
  await startCheckout(page);
  await complete(page, 2, 'buyer@example.com');
  await expect(sheet(page, 'unconfirmed')).toContainText(txnId(2));
  m.txns.set(txnId(2), txn(txnId(2)));
  await page.locator('[data-act="retry"]').click();
  await expect(sheet(page, 'code')).toBeVisible();
});

test('paid with a different email than the signed-in account', async ({ page }) => {
  // an earlier, refunded buyer who is still signed in
  m.email = 'old@example.com';
  await webhook('transaction.completed', txn(txnId(3)));
  await page.goto(app.url + '/#/techniques');
  await page.locator('.account button').click();
  await page.locator('.sheet input').fill('old@example.com');
  await page.locator('.sheet form button').click();
  await enterCode(page);
  await expect(sheet(page, 'done')).toBeVisible();
  await webhook('adjustment.updated', { action: 'refund', status: 'approved', transaction_id: txnId(3) });
  await page.goto('about:blank');

  await startCheckout(page);
  m.email = 'new@example.com';
  m.txns.set(txnId(4), txn(txnId(4)));
  await complete(page, 4, 'new@example.com');
  await expect(sheet(page, 'wrongemail')).toContainText('new@example.com');
  await expect(sheet(page, 'wrongemail')).toContainText('old@example.com');
  await page.locator('[data-act="code"]').click();
  await enterCode(page);
  await expect(sheet(page, 'done')).toBeVisible();
});

test('checkout error shows a sheet; legal pages open', async ({ page }) => {
  await startCheckout(page);
  await page.evaluate(() => window.paddleEvent({ name: 'checkout.error' }));
  await expect(sheet(page, 'error')).toBeVisible();
  for (const p of ['terms', 'refund', 'privacy']) {
    await page.goto(`${app.url}/${p}`);
    await expect(page.locator('h1')).toBeVisible();
  }
});

for (const paywall of [true, false]) {
  test(`owner previews free and paid from the admin page (paywall ${paywall ? 'on' : 'off'})`, async ({ page }) => {
    env.OWNER_EMAIL = 'owner@example.com';
    if (!paywall) env.PADDLE_PRICE_ID = '';
    await page.goto(app.url + '/admin');
    await page.locator('input').fill('owner@example.com');
    await page.locator('form button').click();
    await expect(page.locator('input[inputmode="numeric"]')).toBeVisible();
    await page.locator('input').fill(m.mail.at(-1).code);
    await page.locator('form button').click();
    const view = async (mode, locks) => {
      await page.goto(app.url + '/admin');
      await page.locator(`[data-m="${mode}"]`).click();
      await page.goto(app.url + '/#/techniques');
      await expect(page.locator('.account a')).toBeVisible();
      await expect(page.locator('.tile .lock')).toHaveCount(locks);
    };
    await view('free', 28);
    await view('paid', 0);
    await view('actual', paywall ? 28 : 0);
  });
}

test('progress follows the account to a second device; written work and content do not travel', async ({ page, browser }) => {
  await webhook('transaction.completed', txn(txnId(9)));
  const signIn = async (p) => {
    await p.goto(app.url + '/#/techniques');
    await p.locator('.account button', { hasText: 'Sign in' }).click();
    await p.locator('.sheet input').fill(m.email);
    await p.locator('.sheet form button').click();
    await enterCode(p);
    await p.locator('.sheet [data-close]').click();
    await expect(p.locator('.syncstate')).toHaveText('Synced');
  };
  const state = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('olympiad-tutor:v1')));

  await page.goto(app.url + '/');
  await page.locator('[data-act="done"]').click();
  await page.locator('.donemenu [data-rate="got"]').click();
  const [solved] = Object.keys((await state(page)).p);
  await signIn(page);

  const other = await browser.newContext({ serviceWorkers: 'block' });
  const second = await other.newPage();
  await signIn(second);
  await expect.poll(async () => (await state(second)).p[solved]?.status).toBe('retired');

  // a rating made on the second device reaches the first when its tab returns
  await second.goto(app.url + '/#/');
  await second.locator('[data-act="done"]').click();
  await second.locator('.donemenu [data-rate="later"]').click();
  await expect.poll(() => Object.keys(JSON.parse(env.DB.raw.prepare('SELECT data FROM progress').get().data).p).length).toBe(2);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(async () => Object.keys((await state(page)).p).length).toBe(2);

  const blob = JSON.parse(env.DB.raw.prepare('SELECT data FROM progress').get().data);
  expect(Object.keys(blob).sort()).toEqual(['cue', 'knob', 'knobAt', 'level', 'p', 'seq', 't']);
  await other.close();
});

test('Google button appears when configured, even before buying is on; a failed sign-in shows a sheet', async ({ page }) => {
  Object.assign(env, { GOOGLE_CLIENT_ID: 'cid', GOOGLE_CLIENT_SECRET: 's', RESEND_API_KEY: '' });
  await page.goto(app.url + '/#/techniques');
  await page.locator('.account button').click();
  await expect(sheet(page, 'signin').locator('a[href="/auth/google"]')).toBeVisible();
  await expect(sheet(page, 'signin').locator('input')).toHaveCount(0);
  await page.goto(app.url + '/auth/google/callback?code=x&state=y');
  await expect(sheet(page, 'authfail')).toBeVisible();
});
