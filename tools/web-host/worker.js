// shared.numaworth.com: the Numa Shared web app under /app, and the backend's public pages under
// the branded address.
//
// - /app and below: the web app (an Expo web export, served as a single-page app). No other site
//   may frame it (frame-ancestors 'none', X-Frame-Options DENY).
// - GET pages (home, comparison, calculator, changelog, sitemap, privacy, support, terms, invite
//   pages, Apple's app-site-association): fetched from the backend and served here, so the address
//   stays shared.numaworth.com.
// - Any other GET a person could open: a small "page not found" with a way back.
// - The MCP server for AI agents (/mcp), its protected resource metadata, card sync
//   (/card-sync/spends) and the Numa Pro balance read (/pro/balances): passed through to the
//   backend with the Authorization header intact (a
//   cross-origin redirect drops it), naming this origin so the backend answers with
//   https://shared.numaworth.com/mcp as the resource. Their limits are per token/connection, not
//   per IP.
// - An invite page's "View invite details" form (POST /join/<token>): looked up here, so the address
//   stays branded, when the NUMA_SHARED_INVITE_PROXY_SECRET secret is set. It proves to the backend
//   that the visitor's IP in x-numa-client-ip came from this Worker, so its per-IP limit still counts
//   each person. It uses the backend's own route for this, /proxied-join/<token>. Without the secret,
//   or if the backend refuses it or has no such route, the form gets the 307 below.
// - Anything else (sign-in, other POSTs): sent straight to the backend with a 307, so its rate limits
//   see each person's own IP rather than this Worker's.
const BACKEND = 'https://adept-camel-457.convex.site';
// Read by apps and scripts, never by a person in a browser: these go to the backend like a POST.
const API = [/^\/auth\//, /^\/app-config$/, /^\/card-sync\//];
const messagePage = (title, heading, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Numa Shared</title><style>:root{color-scheme:light dark}body{margin:0;font:17px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;background:#fbfaf6;color:#1e2420}
main{max-width:34rem;margin:0 auto;padding:18vh 22px 48px}h1{font-size:2rem;line-height:1.15;margin:0 0 .6rem}p{color:#595d56;margin:0 0 1.4rem}
a{display:inline-block;padding:12px 0;margin-right:1.4rem;color:#1e2420;font-weight:650}
@media (prefers-color-scheme:dark){body{background:#121512;color:#eef0e6}p{color:#adb1a6}a{color:#eef0e6}}</style></head>
<body><main><h1>${heading}</h1>${body}</main></body></html>`;
const NOT_FOUND = messagePage('Page not found', 'This page doesn’t exist', '<p>The link may be old or mistyped.</p><a href="/">Numa Shared home</a><a href="/app/">Open the app</a>');
// The empty link opens this same invite address again, as a fresh visit.
const INVITE_UNAVAILABLE = messagePage('Invite not loaded', 'Couldn’t load the invite', '<p>Please try again in a moment.</p><a href="">Try again</a>');
const MESSAGE_HEADERS = {
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
};
const PROXIED = [/^\/mcp(\/.*)?$/, /^\/\.well-known\/oauth-protected-resource(\/mcp)?$/, /^\/card-sync\/spends$/, /^\/pro\/balances$/];
const PROXY_HEADERS = ['accept', 'authorization', 'content-type', 'mcp-protocol-version', 'mcp-method', 'mcp-name', 'origin', 'access-control-request-method', 'access-control-request-headers'];
const INVITE = /^\/join\/[^/]+$/;
// Pages whose address ends in "/". "/changelog" is sent to "/changelog/".
const FOLDER_PAGES = ['/alternatives/splitwise/', '/free-tools/split-calculator/', '/changelog/'];
const PAGES = [/^\/$/, /^\/sitemap\.xml$/, /^\/(alternatives\/splitwise|free-tools\/split-calculator|changelog)\/$/, /^\/assets\//, /^\/privacy$/, /^\/support$/, /^\/terms$/, INVITE, /^\/\.well-known\/apple-app-site-association$/];

// FEEDBACK_URL, when set, adds that origin to connect-src. Unset leaves the policy as it is.
function feedbackOrigin(env) {
  const raw = typeof env?.FEEDBACK_URL === 'string' ? env.FEEDBACK_URL.trim() : '';
  if (!raw) return '';
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return '';
    return url.origin;
  } catch {
    return '';
  }
}

function appContentSecurityPolicy(env) {
  const frame = "frame-ancestors 'none'";
  const origin = feedbackOrigin(env);
  if (!origin) return frame;
  return `${frame}; connect-src 'self' https: wss: ${origin}`;
}

// Invite pages lead with the iPhone app or the web app depending on the visitor's device.
function pageHeaders(request, pathname) {
  const headers = { Accept: request.headers.get('Accept') ?? '*/*' };
  if (!INVITE.test(pathname)) return headers;
  const userAgent = request.headers.get('User-Agent');
  if (userAgent) headers['User-Agent'] = userAgent;
  // The invite link on the page names this address, not the backend's.
  headers['x-numa-public-origin'] = new URL(request.url).origin;
  return headers;
}

/**
 * Fetches an invite page once. If the backend can't be reached, or it or a gateway in front of it
 * answers with a server error, the visitor gets a page to try again. It is not tried again here: the
 * backend may already have counted this one. Its own only 5xx is a bare "configuration unavailable",
 * which says nothing a visitor can use.
 */
async function fetchInvite(target, init) {
  const upstream = await fetch(target, init).catch(() => null);
  if (upstream && upstream.status < 500) return upstream;
  return new Response(init.method === 'HEAD' ? null : INVITE_UNAVAILABLE, {
    status: 503,
    headers: { ...MESSAGE_HEADERS, 'Cache-Control': 'no-store' },
  });
}

/** The invite's details from the backend, or null when it must see the visitor itself. */
async function inviteDetails(request, env, url) {
  const secret = env?.NUMA_SHARED_INVITE_PROXY_SECRET;
  const ip = request.headers.get('CF-Connecting-IP');
  if (!secret || !ip) return null;
  const upstream = await fetchInvite(`${BACKEND}/proxied-join/${url.pathname.slice('/join/'.length)}${url.search}`, {
    method: 'POST',
    headers: { ...pageHeaders(request, url.pathname), 'x-numa-invite-proxy-secret': secret, 'x-numa-client-ip': ip },
    redirect: 'manual',
  });
  if (upstream.status === 403 || upstream.status === 404) return null;
  const headers = new Headers(upstream.headers);
  headers.delete('set-cookie');
  return new Response(upstream.body, { status: upstream.status, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/app') return Response.redirect(`${url.origin}/app/${url.search}`, 301);
    if (url.pathname.startsWith('/app/')) {
      const inner = new URL(request.url);
      inner.pathname = url.pathname.slice('/app'.length);
      const res = await env.ASSETS.fetch(new Request(inner, request));
      const headers = new Headers(res.headers);
      // No other site may frame the app: the "Connect to Numa Shared" page must not be overlaid
      // (clickjacking).
      headers.set('Content-Security-Policy', appContentSecurityPolicy(env));
      headers.set('X-Frame-Options', 'DENY');
      headers.set('X-Content-Type-Options', 'nosniff');
      // Not "no-referrer": Google Sign-In checks the page's origin from the Referer header and refuses
      // ("origin is not allowed") without it. Cross-origin requests still carry only the origin,
      // never the path or query.
      headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
      // Bundles and fonts carry a content hash in their names, so a return visit needn't fetch them.
      if (res.ok && /^\/(_expo\/static|assets)\//.test(inner.pathname)) {
        headers.set('Cache-Control', 'public, max-age=31536000, immutable');
      }
      return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
    }
    if (PROXIED.some((p) => p.test(url.pathname))) {
      const headers = new Headers();
      for (const name of PROXY_HEADERS) {
        const value = request.headers.get(name);
        if (value !== null) headers.set(name, value);
      }
      headers.set('x-numa-public-origin', url.origin);
      const upstream = await fetch(`${BACKEND}${url.pathname}${url.search}`, {
        method: request.method,
        headers,
        body: request.method === 'GET' || request.method === 'HEAD' ? undefined : request.body,
        redirect: 'manual',
      });
      const out = new Headers(upstream.headers);
      out.delete('set-cookie');
      return new Response(upstream.body, { status: upstream.status, headers: out });
    }
    if (FOLDER_PAGES.includes(`${url.pathname}/`)) return Response.redirect(`${url.origin}${url.pathname}/${url.search}`, 301);
    // "/privacy/" is the same page as "/privacy".
    const bare = url.pathname.replace(/\/+$/, '');
    if (bare && bare !== url.pathname && PAGES.some((p) => p.test(bare))) return Response.redirect(`${url.origin}${bare}${url.search}`, 301);
    const target = `${BACKEND}${url.pathname}${url.search}`;
    if ((request.method === 'GET' || request.method === 'HEAD') && PAGES.some((p) => p.test(url.pathname))) {
      const load = INVITE.test(url.pathname) ? fetchInvite : fetch;
      const upstream = await load(target, { method: request.method, headers: pageHeaders(request, url.pathname), redirect: 'manual' });
      const headers = new Headers(upstream.headers);
      headers.delete('set-cookie');
      // Submitting the invite page's POST form may redirect (307) to the backend; CSP3 enforces
      // form-action on redirect targets, so permit the backend origin alongside 'self'.
      const csp = headers.get('content-security-policy');
      if (csp && url.pathname.startsWith('/join/')) {
        headers.set('Content-Security-Policy', csp.replace(/form-action 'self'/, `form-action 'self' ${BACKEND}`));
      }
      return new Response(upstream.body, { status: upstream.status, headers });
    }
    if ((request.method === 'GET' || request.method === 'HEAD') && !API.some((p) => p.test(url.pathname))) {
      return new Response(request.method === 'HEAD' ? null : NOT_FOUND, {
        status: 404,
        headers: MESSAGE_HEADERS,
      });
    }
    if (request.method === 'POST' && INVITE.test(url.pathname)) {
      const details = await inviteDetails(request, env, url);
      if (details) return details;
    }
    return Response.redirect(target, 307);
  },
};
