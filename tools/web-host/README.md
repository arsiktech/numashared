# shared.numaworth.com

A Cloudflare Worker that puts Numa Shared under its own address:

| Path | What happens |
|---|---|
| `/app/…` | The web app (an Expo web export of `app/`, served as a single-page app). Sent with `Content-Security-Policy: frame-ancestors 'none'` and `X-Frame-Options: DENY`, so no other site can frame it (the Connect page must not be overlaid). When `FEEDBACK_URL` is set, that origin is added to `connect-src`. |
| `/`, `/alternatives/splitwise/`, `/free-tools/split-calculator/`, `/changelog/`, `/sitemap.xml`, `/assets/…`, `/privacy`, `/support`, `/terms`, `/join/<token>`, `/.well-known/apple-app-site-association` | Fetched from the backend and served here, so the address stays branded. |
| `/mcp`, `/mcp/…`, `/.well-known/oauth-protected-resource[/mcp]` | Passed through to the backend (method, body and `Authorization` kept), with `x-numa-public-origin` naming this origin. AI agents connect here. |
| `POST /join/<token>` (an invite's details) | With `NUMA_SHARED_INVITE_PROXY_SECRET` set here and on the backend: looked up through the Worker, so the address stays branded, with the visitor's IP passed along for the backend's per-IP limit. Otherwise `307` to the backend. If the backend is down, opening an invite or its details gives a page to try again. |
| any other page a browser opens | A small "page not found" with links home and to the app. |
| `/auth/…`, `/app-config`, `/card-sync/…`, any other POST | `307` to the backend, so its rate limits see each person's own IP. |

Hashed bundles and fonts under `/app/_expo/static/` and `/app/assets/` are served with a one-year
immutable cache, so a return visit opens without downloading the app again.

The web app calls the backend directly. The backend answers it with CORS headers only for origins
listed in `NUMA_SHARED_WEB_ORIGINS`.

## Deploy

```sh
npm install
GOOGLE_WEB_CLIENT_ID=<web OAuth client id> APPLE_WEB_CLIENT_ID=<Apple Services ID> npm run build   # exports app/ under /app into dist/
CLOUDFLARE_API_TOKEN=… npm run deploy
```

The export keeps `EXPO_PUBLIC_FEEDBACK_URL`, `EXPO_PUBLIC_FEEDBACK_APP` and `EXPO_PUBLIC_FEEDBACK_KEY` when they are already set. With any of them empty, the web app shows no feedback button. `FEEDBACK_URL` on the worker, when set, is the same address.

The token needs Workers Scripts edit and Workers Routes edit on the `numaworth.com` zone. The
hostname must not be attached to another Pages project or Worker.

## One-time settings elsewhere

- Backend (Convex) environment:
  - `NUMA_SHARED_WEB_ORIGINS=https://shared.numaworth.com` (also lets invite pages put this address in
    the link they hand to the iPhone app)
  - `NUMA_SHARED_WEB_APP_URL=https://shared.numaworth.com/app`
  - `NUMA_SHARED_APP_STORE_URL=https://apps.apple.com/app/numa-shared/id6790012321`: the home page's
    App Store badge and the invite pages' iPhone link. Without it, invites fall back to
    `NUMA_SHARED_TESTFLIGHT_URL=https://testflight.apple.com/join/…`
- Invite details under the branded address (optional; without it they open on the backend's address):
  one random value of at least 32 characters, used for nothing else, stored as the secret
  `NUMA_SHARED_INVITE_PROXY_SECRET` in both places. Set it on the backend (Convex environment) and on the
  Worker (`npx wrangler secret put NUMA_SHARED_INVITE_PROXY_SECRET`). If the values differ, or the
  backend is a version without the `/proxied-join/` route, the Worker falls back to the `307`. Whoever holds the value can
  name any IP, which bypasses the 20-a-minute limit per visitor but not the 10-a-minute limit per code.
- Apple (Sign in with Apple on the web): a Services ID grouped with the app's App ID
  (`tech.arsik.numashared`), with domain `shared.numaworth.com` and return URL
  `https://shared.numaworth.com/app/`. Backend: `SIWA_WEB_CLIENT_ID=<Services ID>` and
  `SIWA_WEB_REDIRECT_URI=https://shared.numaworth.com/app/`. Without the Services ID the web shows
  only Google.
- Google Cloud: add `https://shared.numaworth.com` to the web client's Authorized JavaScript origins,
  or Google sign-in on the web is refused.

`npm run dev` serves it locally at http://localhost:8787 (the web app still talks to the live
backend, which refuses `localhost` as an origin).
