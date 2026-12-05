#!/usr/bin/env bash
# Switch Paddle from sandbox to live. Run once Paddle has approved the live account.
# Usage: deploy/go-live.sh pri_LIVE_PRICE_ID
# The Paddle and Resend accounts are shared with Chess Tutor: add new items only, never edit or revoke its
# webhook, keys, token or price, and leave an existing Default payment link as it is.
# First, in the LIVE Paddle dashboard: have https://math.olympiad.vighneshrege.com approved, add the webhook https://math.olympiad.vighneshrege.com/api/paddle/webhook
# (transaction.completed, adjustment.created, adjustment.updated), and have the live
# client-side token, API key and webhook secret ready to paste into the terminal.
set -euo pipefail
cd "$(dirname "$0")/.."
PRICE="${1:-}"
[[ "$PRICE" =~ ^pri_[0-9a-z]{20,40}$ ]] || { echo "Usage: $0 pri_<live price id>"; exit 1; }
sed -i.bak -E "s/\"PADDLE_ENV\": \"[a-z]+\"/\"PADDLE_ENV\": \"live\"/; s/\"PADDLE_PRICE_ID\": \"[0-9a-z_]*\"/\"PADDLE_PRICE_ID\": \"$PRICE\"/" wrangler.jsonc
rm -f wrangler.jsonc.bak
grep -n '"PADDLE_' wrangler.jsonc
npm test
echo "Paste each LIVE secret when asked (they replace the sandbox ones):"
for s in PADDLE_CLIENT_TOKEN PADDLE_API_KEY PADDLE_WEBHOOK_SECRET; do npx wrangler secret put "$s" --name math-olympiad; done
npx wrangler d1 migrations apply math-olympiad --remote
npm run deploy
git add wrangler.jsonc && git commit -m "Paddle: switch to live" && git push
curl -s https://math.olympiad.vighneshrege.com/api/me | grep -o '"env":"[a-z]*"'
