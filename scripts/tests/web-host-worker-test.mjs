// The shared.numaworth.com Worker passes AI agents' MCP calls through to the backend instead of
// redirecting them, because a cross-origin redirect drops the Authorization header.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";

import worker from "../../tools/web-host/worker.js";

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function capture(response = new Response("{}", { status: 200, headers: { "content-type": "application/json" } })) {
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return response; };
  return calls;
}

const env = { ASSETS: { fetch: async () => new Response("app") } };

test("POST /mcp is proxied with its bearer token and names the public origin", async () => {
  const calls = capture();
  const response = await worker.fetch(new Request("https://shared.numaworth.com/mcp", {
    method: "POST",
    headers: { authorization: "Bearer nsat_x", "content-type": "application/json", "mcp-protocol-version": "2026-07-28", "x-numa-public-origin": "https://evil.example" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  }), env);
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://adept-camel-457.convex.site/mcp");
  const headers = calls[0].init.headers;
  assert.equal(headers.get("authorization"), "Bearer nsat_x");
  assert.equal(headers.get("mcp-protocol-version"), "2026-07-28");
  assert.equal(headers.get("x-numa-public-origin"), "https://shared.numaworth.com");
  assert.equal(calls[0].init.method, "POST");
});

test("protected resource metadata is proxied, not 404", async () => {
  for (const path of ["/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"]) {
    const calls = capture();
    const response = await worker.fetch(new Request(`https://shared.numaworth.com${path}`), env);
    assert.equal(response.status, 200);
    assert.equal(calls[0].url, `https://adept-camel-457.convex.site${path}`);
  }
});

test("a 401 from the backend reaches the agent with its WWW-Authenticate header", async () => {
  capture(new Response("{}", { status: 401, headers: { "www-authenticate": "Bearer resource_metadata=\"x\"" } }));
  const response = await worker.fetch(new Request("https://shared.numaworth.com/mcp", { method: "POST", body: "{}" }), env);
  assert.equal(response.status, 401);
  assert.match(response.headers.get("www-authenticate"), /resource_metadata/);
});

test("the app, including the Connect page, may not be framed by another site", async () => {
  const assets = {
    fetch: async (request) => new URL(request.url).pathname === "/missing"
      ? new Response("not found", { status: 404 })
      : new Response("app", { status: 200, headers: { "content-type": "text/html" } }),
  };
  for (const path of ["/app/", "/app/connect?request=nsar_x", "/app/_expo/static/js/web/entry-abc.js", "/app/missing"]) {
    const response = await worker.fetch(new Request(`https://shared.numaworth.com${path}`), { ASSETS: assets });
    assert.equal(response.headers.get("content-security-policy"), "frame-ancestors 'none'", path);
    assert.equal(response.headers.get("x-frame-options"), "DENY", path);
  }
  const bundle = await worker.fetch(new Request("https://shared.numaworth.com/app/_expo/static/js/web/entry-abc.js"), { ASSETS: assets });
  assert.equal(bundle.headers.get("cache-control"), "public, max-age=31536000, immutable");
  assert.equal(await bundle.text(), "app");
  const missing = await worker.fetch(new Request("https://shared.numaworth.com/app/missing"), { ASSETS: assets });
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("cache-control"), null);
});

test("the app sends its origin as Referer, which Google Sign-In needs", async () => {
  // With "no-referrer", Google's sign-in button fails: "The given origin is not allowed for the given client ID".
  const assets = { fetch: async () => new Response("app", { status: 200 }) };
  const response = await worker.fetch(new Request("https://shared.numaworth.com/app/setup/account"), { ASSETS: assets });
  assert.equal(response.headers.get("referrer-policy"), "strict-origin-when-cross-origin");
});

test("a feedback address adds its origin to the app connect-src", async () => {
  const assets = { fetch: async () => new Response("app", { status: 200, headers: { "content-type": "text/html" } }) };
  const on = await worker.fetch(new Request("https://shared.numaworth.com/app/"), {
    ASSETS: assets,
    FEEDBACK_URL: "https://feedback.invalid/notes",
  });
  assert.equal(on.headers.get("content-security-policy"), "frame-ancestors 'none'; connect-src 'self' https: wss: https://feedback.invalid");
  for (const extra of [{}, { FEEDBACK_URL: "" }, { FEEDBACK_URL: "not a url" }]) {
    const off = await worker.fetch(new Request("https://shared.numaworth.com/app/home"), { ASSETS: assets, ...extra });
    assert.equal(off.headers.get("content-security-policy"), "frame-ancestors 'none'");
  }
});

test("the sitemap and the public pages are served under the branded address, not 404", async () => {
  for (const path of ["/sitemap.xml", "/alternatives/splitwise/", "/free-tools/split-calculator/", "/changelog/"]) {
    const calls = capture();
    const response = await worker.fetch(new Request(`https://shared.numaworth.com${path}`), env);
    assert.equal(response.status, 200, path);
    assert.equal(calls[0].url, `https://adept-camel-457.convex.site${path}`);
  }
  for (const path of ["/alternatives/splitwise", "/free-tools/split-calculator", "/changelog"]) {
    const response = await worker.fetch(new Request(`https://shared.numaworth.com${path}?ref=x`), env);
    assert.equal(response.status, 301, path);
    assert.equal(response.headers.get("location"), `https://shared.numaworth.com${path}/?ref=x`);
  }
  for (const path of ["/alternatives/", "/changelog//", "/sitemap.xml.bak"]) {
    assert.equal((await worker.fetch(new Request(`https://shared.numaworth.com${path}`), env)).status, 404, path);
  }
});

test("other POSTs still redirect so rate limits see the caller", async () => {
  const calls = capture();
  const response = await worker.fetch(new Request("https://shared.numaworth.com/auth/refresh", { method: "POST", body: "{}" }), env);
  assert.equal(response.status, 307);
  assert.equal(calls.length, 0);
});

test("POST /pro/balances is proxied so the bearer key is preserved", async () => {
  const calls = capture(new Response("{}", { status: 200, headers: { "content-type": "application/json" } }));
  const response = await worker.fetch(new Request("https://shared.numaworth.com/pro/balances", {
    method: "POST",
    headers: { authorization: "Bearer nspro_example", "content-type": "application/json" },
    body: JSON.stringify({ household: "household-id" }),
  }), env);
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://adept-camel-457.convex.site/pro/balances");
  assert.equal(calls[0].init.headers.get("authorization"), "Bearer nspro_example");
});

test("POST /card-sync/spends is proxied so the bearer key is preserved", async () => {
  const calls = capture(new Response(JSON.stringify({ outcomes: [] }), { status: 200, headers: { "content-type": "application/json" } }));
  const response = await worker.fetch(new Request("https://shared.numaworth.com/card-sync/spends", {
    method: "POST",
    headers: { authorization: "Bearer nscs_test", "content-type": "application/json" },
    body: JSON.stringify({ spends: [] }),
  }), env);
  assert.equal(response.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://adept-camel-457.convex.site/card-sync/spends");
  assert.equal(calls[0].init.headers.get("authorization"), "Bearer nscs_test");
});

test("GET /join/* allows the invite form 307 redirect to the backend under CSP3", async () => {
  capture(new Response("<form method='post'></form>", {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
    },
  }));
  const response = await worker.fetch(new Request("https://shared.numaworth.com/join/ABC234"), env);
  assert.equal(response.status, 200);
  assert.equal(
    response.headers.get("content-security-policy"),
    "default-src 'none'; form-action 'self' https://adept-camel-457.convex.site; frame-ancestors 'none'",
  );
});

test("invite pages are told the visitor's device; other pages are not", async () => {
  for (const [path, expected] of [["/join/TEST42", "Example iPhone"], ["/privacy", undefined]]) {
    const calls = capture();
    await worker.fetch(new Request(`https://shared.numaworth.com${path}`, { headers: { "user-agent": "Example iPhone" } }), env);
    assert.equal(calls[0].init.headers["User-Agent"], expected, path);
    assert.equal(calls[0].init.headers["x-numa-public-origin"], expected && "https://shared.numaworth.com", path);
  }
});

const inviteForm = (headers = {}) => new Request("https://shared.numaworth.com/join/TEST42?code=TEST42", {
  method: "POST",
  headers: { "cf-connecting-ip": "203.0.113.7", "user-agent": "Example iPhone", ...headers },
});
const inviteEnv = { ...env, NUMA_SHARED_INVITE_PROXY_SECRET: "made-up-proxy-secret-0123456789abcdef" };

test("with the shared secret, invite details are served here and name the visitor's own IP", async () => {
  const calls = capture(new Response("details", { status: 200, headers: { "set-cookie": "a=b" } }));
  const response = await worker.fetch(inviteForm({ "x-numa-client-ip": "198.51.100.1", "x-numa-invite-proxy-secret": "forged" }), inviteEnv);
  assert.equal(response.status, 200);
  assert.equal(await response.text(), "details");
  assert.equal(response.headers.get("set-cookie"), null);
  assert.equal(calls[0].url, "https://adept-camel-457.convex.site/proxied-join/TEST42?code=TEST42");
  assert.deepEqual(calls[0].init.headers, {
    Accept: "*/*",
    "User-Agent": "Example iPhone",
    "x-numa-public-origin": "https://shared.numaworth.com",
    "x-numa-invite-proxy-secret": inviteEnv.NUMA_SHARED_INVITE_PROXY_SECRET,
    "x-numa-client-ip": "203.0.113.7",
  });
});

test("a limited visitor sees the limit, not a redirect around it", async () => {
  capture(new Response("Please wait and try again.", { status: 429, headers: { "retry-after": "60" } }));
  const response = await worker.fetch(inviteForm(), inviteEnv);
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("retry-after"), "60");
});

test("a backend that can't be reached gives a page to retry, not a crash or a second count", async () => {
  globalThis.fetch = async () => { throw new TypeError("network"); };
  const response = await worker.fetch(inviteForm(), inviteEnv);
  assert.equal(response.status, 503);
  assert.match(await response.text(), /try again/);
});

test("a gateway's error gives the same page after one lookup, and the next try works", async () => {
  for (const status of [500, 502, 503, 504, 522]) {
    const calls = capture(new Response("Gateway Timeout", { status }));
    const response = await worker.fetch(inviteForm(), inviteEnv);
    const body = await response.text();
    assert.equal(response.status, 503, String(status));
    assert.match(body, /try again/);
    assert.doesNotMatch(body, /Gateway/);
    assert.match(response.headers.get("content-type"), /text\/html/);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(calls.length, 1, String(status));
  }
  capture(new Response("details", { status: 200 }));
  const next = await worker.fetch(inviteForm(), inviteEnv);
  assert.equal(next.status, 200);
  assert.equal(await next.text(), "details");
});

test("opening an invite while the backend is down gives the same page; other pages are untouched", async () => {
  const open = (path, method = "GET") => worker.fetch(new Request(`https://shared.numaworth.com${path}`, { method }), env);
  globalThis.fetch = async () => { throw new TypeError("network"); };
  const offline = await open("/join/TEST42");
  assert.equal(offline.status, 503);
  assert.match(await offline.text(), /try again/);
  capture(new Response("Bad Gateway", { status: 502 }));
  assert.match(await (await open("/join/TEST42")).text(), /try again/);
  capture(new Response("Bad Gateway", { status: 502 }));
  assert.equal(await (await open("/join/TEST42", "HEAD")).text(), "");
  capture(new Response("Bad Gateway", { status: 502 }));
  const privacy = await open("/privacy");
  assert.equal(privacy.status, 502);
  assert.equal(await privacy.text(), "Bad Gateway");
});

test("without the secret, or when the backend refuses it or is too old, the form goes to the backend itself", async () => {
  const unset = capture();
  const redirected = await worker.fetch(inviteForm(), env);
  assert.equal(redirected.status, 307);
  assert.equal(redirected.headers.get("location"), "https://adept-camel-457.convex.site/join/TEST42?code=TEST42");
  assert.equal(unset.length, 0);

  for (const status of [403, 404]) {
    const refused = capture(new Response("{}", { status }));
    assert.equal((await worker.fetch(inviteForm(), inviteEnv)).status, 307);
    assert.equal(refused.length, 1);
  }
});
