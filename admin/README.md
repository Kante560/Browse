# Zync Admin

See who is using Zync, watch their ping, and message, disconnect or block them.

- **Server:** Cloudflare Worker + one Durable Object (`worker/`). It holds the WebSocket connections and a SQLite database.
- **Dashboard:** React + Tailwind (`web/`), served by the same Worker.
- **Protocol:** what the Zync app may send is defined in `shared/protocol.ts`. Never URLs, typed text, button labels, profile names, cookies or proxy details.

## Run it locally

```bash
npm install
npm run dev          # prints the address and a local password
npm run fake-users   # in a second terminal: six pretend users
npm run typecheck && npm test
```

## Deploy

Needs a Cloudflare account.

```bash
npx wrangler login
npm run deploy
npx wrangler secret put ADMIN_PASSWORD   # 12+ characters; use a password manager
```

Sign-in stays off until `ADMIN_PASSWORD` is set. Changing it does not end existing dashboard sign-ins (they last 7 days): sign out to end yours.

## Free plan limits (checked December 2026)

| Limit per day | What uses it |
|---|---|
| 100,000 requests | A connected app reports every 30 s, and 20 messages count as one request: about 144 a day for an app open 24 h |
| 100,000 rows written | Sign-ins, sign-outs, admin actions and a once-a-minute cleanup timer. Pings are not written to the database |
| 13,000 GB-s | At most about 10,800, even if the server is busy all day |

If a limit is reached, the server stops working until 00:00 UTC.

## Good to know

- Keys are stored as hashes. A lost key can't be recovered: revoke it and create a new one.
- **Disconnect** ends one session; the person can sign in again. **Block** stops the key until you unblock it. **Revoke** is permanent.
- The activity log keeps the latest 5,000 entries.
- Deploying a new version drops all connections for a moment; apps reconnect by themselves.
