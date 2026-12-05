# Deploy

Live at https://math.olympiad.vighneshrege.com. Every push to `main` deploys via Workers Builds (`npm run build`, `npx wrangler deploy`). Manual: `npm run deploy`.
New database migrations are applied by hand: `npx wrangler d1 migrations apply math-olympiad --remote`.

## Paywall
Free: every MathNet-derived problem and the 30 easiest originals (`build.mjs`). Locked: technique chapters and other originals; they ship only inside the Worker (`worker/paid.json`, generated).
It appears only when `PADDLE_PRICE_ID` (in `wrangler.jsonc`) and the secrets `PADDLE_CLIENT_TOKEN`, `PADDLE_API_KEY`, `PADDLE_WEBHOOK_SECRET`, `RESEND_API_KEY` are all set. Otherwise everything is open.
Secrets: `npx wrangler secret put NAME --name math-olympiad`.

## Google sign-in
Its own Google Cloud project and OAuth client (not Chess Tutor's). Redirect URI `https://math.olympiad.vighneshrege.com/auth/google/callback`; secrets `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`. Anyone can sign in with it and sync; unlocking still needs a purchase on that email.

## Sync
Signed-in accounts sync progress and ratings (`src/sync.js`, table `progress`). Written work stays on the device.

## Admin
`/admin`, owner only (secret `OWNER_EMAIL`; needs `RESEND_API_KEY` for the sign-in code). View the app as Actual, Free or Paid on that browser, and see setup state and purchases.

## Shared with Chess Tutor
One Paddle account and one Resend account serve both apps. Only add new items: never edit, rotate or delete Chess Tutor's webhook, API key, client token, price or Default payment link (set the link only if it is empty). `CODE_DAILY_CAP` keeps this app from using up the email quota.

## Going live
Before: lawyer review of terms, refund and privacy pages; settle the MathNet copyright question (LICENSES.md).
1. Live Paddle dashboard: product and $9 one-time price, Default payment link (only if empty), website approval for `https://math.olympiad.vighneshrege.com`, webhook `/api/paddle/webhook` (transaction.completed, adjustment.created, adjustment.updated), client-side token, API key (transaction.read, customer.read).
2. `deploy/go-live.sh pri_<live price id>`: sets `PADDLE_ENV=live`, the price id and the three live secrets, tests, deploys, pushes.
3. Buy once with a real card and confirm the chapters unlock and the code email arrives. Refund it in Paddle and confirm they relock when you return to the tab.

Sandbox purchases never unlock anything once live. To go back, set `PADDLE_ENV` to `sandbox` and restore the sandbox price id and secrets.
