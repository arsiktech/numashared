import { convexTest } from "convex-test";
import { makeFunctionReference } from "convex/server";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import type { Doc } from "./_generated/dataModel";
import { sha256Hex } from "./lib/hash";
import { hashInviteCode } from "./lib/inviteCode";
import schema from "./schema";
import { modules } from "./test.setup";

const nowMillis = 1_750_000_000_000;
const inviteSecret = "web-test-token-hash-secret-at-least-32-bytes";
const setMinimumSupportedBuild = makeFunctionReference<"mutation">(
  "configuration:setMinimumSupportedBuild",
);

async function seedInvite(
  t: ReturnType<typeof convexTest>,
  args: {
    code: string;
    token?: string;
    status?: Doc<"invites">["status"];
    kind?: Doc<"invites">["kind"];
    expiresAt?: number;
    potName?: string;
    minimumReaderSchemaVersion?: bigint;
  },
): Promise<void> {
  await t.run(async (ctx) => {
    const codeDigest = await sha256Hex(args.code);
    const accountId = await ctx.db.insert("accounts", {
      publicAccountId: `account-${args.code}`,
      appleSubjectHash: `subject-${args.code}`,
      createdAt: nowMillis,
    });
    const potId = `01890f5e-7b00-7000-8000-${args.code.padStart(12, "0")}`;
    await ctx.db.insert("pots", {
      potId,
      currencyCode: "EUR",
      currencyExponent: 2n,
      orderedUnitIds: ["01890f5e-7b00-7000-8000-000000000001"],
      ownerAccountId: accountId,
      ...(args.potName === undefined ? {} : { name: args.potName }),
      minimumReaderSchemaVersion: args.minimumReaderSchemaVersion ?? 1n,
      nextSequence: 1n,
      nextTextRevision: 1n,
      positiveContributionBudget: 0n,
      negativeContributionBudget: 0n,
      createdAt: nowMillis,
    });
    await ctx.db.insert("invites", {
      potId,
      inviteId: `01890f5e-7b00-7000-9000-${codeDigest.slice(0, 12)}`,
      kind: args.kind ?? "perMember",
      tokenHash: await sha256Hex(
        args.token ?? `long-token-${args.code}`.padEnd(40, "x"),
      ),
      codeHash: await hashInviteCode(args.code, inviteSecret),
      ...(args.kind === "potLink"
        ? {}
        : { pendingMemberId: "01890f5e-7b00-7000-8000-000000000002" }),
      issuedByAccountId: accountId,
      status: args.status ?? "active",
      expiresAt: args.expiresAt ?? nowMillis + 86_400_000,
      createdAt: nowMillis,
    });
  });
}

async function preview(
  t: ReturnType<typeof convexTest>,
  code: string,
  source = `source-${code}`,
): Promise<Response> {
  return await t.fetch(`/join/${code}`, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "x-numa-shared-test-source": source,
    },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(nowMillis);
  vi.stubEnv("NUMA_SHARED_PRODUCT", "numa-shared");
  vi.stubEnv("NUMA_SHARED_DEPLOYMENT_CLASS", "anonymous-local");
  vi.stubEnv("NUMA_SHARED_DEPLOYMENT_NAME", "anonymous-agent");
  vi.stubEnv("CONVEX_CLOUD_URL", "http://127.0.0.1:3210");
  vi.stubEnv("CONVEX_SITE_URL", "http://127.0.0.1:3211");
  vi.stubEnv(
    "NUMA_SHARED_TOKEN_HASH_SECRET",
    inviteSecret,
  );
  vi.stubEnv(
    "NUMA_SHARED_APP_IDENTIFIER",
    "794UJ787LZ.tech.arsik.numashared",
  );
  vi.stubEnv(
    "NUMA_SHARED_APP_STORE_URL",
    "https://apps.apple.com/app/id1234567890",
  );
  vi.stubEnv("NUMA_SHARED_CONTROLLER_NAME", "Arseny & Co");
  vi.stubEnv("NUMA_SHARED_CONTROLLER_ADDRESS", "Madrid, Spain");
  vi.stubEnv("NUMA_SHARED_PRIVACY_EMAIL", "privacy@example.com");
  vi.stubEnv("NUMA_SHARED_SUPPORT_EMAIL", "support@example.com");
  vi.stubEnv(
    "NUMA_SHARED_TRANSFER_MECHANISM",
    "the controller-approved Convex DPA transfer safeguard.",
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("free-host web entry", () => {
  test("serves the Numa Shared marketing root with the narrowest CSP it needs", async () => {
    const t = convexTest(schema, modules);
    const response = await t.fetch("/");
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-security-policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; font-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    );
    expect(body).toContain("Numa Shared");
    expect(body).toContain("Shared expenses,<br>made clear.");
    expect(body).toContain("Never moves money");
    expect(body).toContain('href="/privacy"');
    expect(body).toContain('href="/support"');
    expect(body).toContain('href="/terms"');
    expect(body).toContain('class="store" href="https://apps.apple.com/app/id1234567890"><img src="/assets/app-store-badge.svg?v=');
    expect(body).toContain('alt="Download on the App Store"');
    expect(body).not.toMatch(/TestFlight|beta/i);
    expect(body).not.toContain("{{");
    expect(body).not.toContain("shared.numaworth.com");
    expect(body).not.toContain("\u2014");
    // Progressive enhancement: one same-origin script, no inline script, no
    // third-party hosts beyond the App Store listing, and no claims the product can't back.
    expect(body.match(/<script\b/gi)).toHaveLength(1);
    expect(body).toMatch(/<script src="\/assets\/home\.js\?v=[0-9a-f]{10}"><\/script>/);
    expect(body).not.toMatch(/https?:\/\/(?!apps\.apple\.com)/i);
    expect(body).not.toMatch(/<link\b[^>]*rel=["']stylesheet["']/i);
    expect(body).not.toMatch(/free forever|no data collection/i);
    for (const match of body.matchAll(/src="(\/assets\/[^"]+)"/g)) {
      expect(match[1]).toMatch(/^\/assets\/[a-z0-9.-]+\?v=[0-9a-f]{10}$/);
    }
  });

  test("serves the marketing route's static files and nothing else under /assets/", async () => {
    const t = convexTest(schema, modules);
    const script = await t.fetch("/assets/home.js");
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(script.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await script.text()).toContain("the page is the shared table");

    const font = await t.fetch("/assets/bricolage-700.woff2");
    expect(font.headers.get("content-type")).toBe("font/woff2");
    const fontBytes = new Uint8Array(await font.arrayBuffer());
    expect(String.fromCharCode(...fontBytes.slice(0, 4))).toBe("wOF2");

    const badge = await t.fetch("/assets/app-store-badge.svg");
    expect(badge.status).toBe(200);
    expect(badge.headers.get("content-type")).toBe("image/svg+xml");
    expect(badge.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await badge.text()).toMatch(/^<svg\b/);
    for (const name of ["app-home.webp", "app-expense.webp"]) {
      const image = await t.fetch(`/assets/${name}`);
      expect(image.status).toBe(200);
      expect(image.headers.get("content-type")).toBe("image/webp");
      const bytes = new Uint8Array(await image.arrayBuffer());
      expect(String.fromCharCode(...bytes.slice(0, 4))).toBe("RIFF");
    }

    for (const path of ["/assets/", "/assets/missing.js", "/assets/constructor", "/assets/__proto__", "/assets/..%2Fhttp.ts"]) {
      const response = await t.fetch(path);
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    }
  });

  test("serves a sitemap whose every address is a page that answers", async () => {
    const t = convexTest(schema, modules);
    const response = await t.fetch("/sitemap.xml");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8");

    const xml = await response.text();
    expect(xml).toMatch(/^<\?xml version="1\.0" encoding="UTF-8"\?>/);
    const paths = [...xml.matchAll(/<loc>https:\/\/shared\.numaworth\.com([^<]*)<\/loc>/g)].map((m) => m[1]);
    expect(paths).toEqual([
      "/", "/alternatives/splitwise/", "/free-tools/split-calculator/", "/changelog/", "/privacy", "/support", "/terms",
    ]);
    for (const path of paths) expect((await t.fetch(path)).status, path).toBe(200);
  });

  test("serves the pages beside the home page, with only the calculator running a script", async () => {
    vi.stubEnv("NUMA_SHARED_WEB_APP_URL", "https://shared.example.com/app");
    const t = convexTest(schema, modules);
    for (const path of ["/alternatives/splitwise/", "/free-tools/split-calculator/", "/changelog/"]) {
      const response = await t.fetch(path);
      const body = await response.text();
      expect(response.status, path).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(response.headers.get("content-security-policy")).toContain("default-src 'none'");
      expect(body).toContain(`<link rel="canonical" href="https://shared.numaworth.com${path}">`);
      expect(body).toContain('href="mailto:support@example.com"');
      expect(body).toContain('class="pill__go" href="https://shared.example.com/app/"');
      expect(body).not.toContain("{{");
      expect(body).not.toContain("<!--");
      expect(body).not.toContain("\u2014");
      expect(body.match(/<script\b/gi)?.length ?? 0).toBe(path.startsWith("/free-tools/") ? 1 : 0);
    }
    const script = await t.fetch("/assets/split-calculator.js");
    expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(await script.text()).toContain("Household split calculator");

    vi.stubEnv("NUMA_SHARED_SUPPORT_EMAIL", "");
    expect((await t.fetch("/changelog/")).status).toBe(503);
  });

  test("marks an invalid choice in the calculator as visibly as an invalid field", async () => {
    const t = convexTest(schema, modules);
    const body = await (await t.fetch("/free-tools/split-calculator/")).text();
    const rule = body.match(/^([^{}\n]*aria-invalid="true"[^{}\n]*)\{([^}]*)\}/m);
    expect(rule?.[1].split(",")).toEqual(['.calc input[aria-invalid="true"]', '.calc select[aria-invalid="true"]']);
    expect(rule?.[2]).toContain("border-color:#A8321A");
  });

  test("documents one web route per line", async () => {
    const path = "../docs/WEB.md?raw";
    const doc = ((await import(/* @vite-ignore */ path)) as { default: string }).default;
    expect(doc).not.toContain("\\n- ");
    expect(doc).toMatch(/^- `GET \/sitemap\.xml`/m);
  });

  test("keeps every other HTML route on the strict no-script CSP", async () => {
    const t = convexTest(schema, modules);
    const strict = "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'";
    for (const path of ["/privacy", "/support", "/terms", "/join/abc-123"]) {
      const response = await t.fetch(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("content-security-policy")).toBe(strict);
      expect(await response.text()).not.toMatch(/<script\b/i);
    }
  });

  test("serves a direct modern AASA document for join links only", async () => {
    const t = convexTest(schema, modules);
    const response = await t.fetch("/.well-known/apple-app-site-association");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("location")).toBeNull();
    await expect(response.json()).resolves.toEqual({
      applinks: {
        apps: [],
        details: [{
          appIDs: ["794UJ787LZ.tech.arsik.numashared"],
          components: [{
            "/": "/join/*",
            caseSensitive: false,
            comment: "Matches Numa Shared invite links only.",
          }],
        }],
      },
    });
  });

  test("the home page leads into the web app when there is one", async () => {
    vi.stubEnv("NUMA_SHARED_WEB_APP_URL", "https://shared.example.com/app");
    const t = convexTest(schema, modules);
    const body = await (await t.fetch("/")).text();
    expect(body).toContain('class="link" href="https://shared.example.com/app/">Open the web app');
    expect(body).toContain('class="orb orb--link" data-orb href="https://shared.example.com/app/"');
    // The orb is a real link, so nothing around it may hide it from screen readers: the stage's
    // decorative parts carry aria-hidden themselves.
    expect(body).not.toMatch(/class="stage"[^>]*aria-hidden/);
    expect(body).not.toMatch(/<a\b[^>]*aria-hidden/);
    expect(body).toContain("Free, with no ads.");
    expect(body).not.toContain("<!--");
    expect(body).not.toContain("{{");
    expect(body).not.toMatch(/Come to the table|Press the orb|on this iPhone/);

    vi.stubEnv("NUMA_SHARED_WEB_APP_URL", "");
    const plain = await (await t.fetch("/")).text();
    expect(plain).not.toContain("Open the web app");
    expect(plain).not.toContain("start in your browser");
    expect(plain).toContain('class="store" href="https://apps.apple.com/app/id1234567890"');
    expect(plain).not.toContain("<!--");
  });

  test("without an App Store listing the home page offers only the web app", async () => {
    vi.stubEnv("NUMA_SHARED_APP_STORE_URL", "");
    vi.stubEnv("NUMA_SHARED_WEB_APP_URL", "https://shared.example.com/app");
    const t = convexTest(schema, modules);
    const response = await t.fetch("/");
    const body = await response.text();

    expect(response.status).toBe(200);
    expect(body).toContain('class="button" href="https://shared.example.com/app/">Open the web app');
    expect(body).toContain("It works in your browser.");
    expect(body).not.toContain("apps.apple.com");
    expect(body).not.toContain("app-store-badge");
    expect(body).not.toContain("<!--");

    const support = await t.fetch("/support");
    expect(support.status).toBe(200);
    const supportBody = await support.text();
    expect(supportBody).toContain('href="/">Numa Shared home');
    expect(supportBody).not.toContain("apps.apple.com");

    vi.stubEnv("NUMA_SHARED_SUPPORT_EMAIL", "");
    expect((await t.fetch("/")).status).toBe(503);
  });

  test("keeps crawler-visible invite HTML generic until a deliberate POST", async () => {
    const t = convexTest(schema, modules);
    await seedInvite(t, { code: "ABC123", potName: "Casa Mar" });

    const response = await t.fetch("/join/abc-123");
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("content-security-policy")).not.toContain("script-src");
    expect(body).toContain("<meta property=\"og:title\" content=\"Numa Shared invite\">");
    expect(body).toContain("<form method=\"post\">");
    expect(body).toContain("https://apps.apple.com/app/id1234567890");
    expect(body).not.toContain("Casa Mar");
    expect(body).not.toContain("perMember");
    expect(body).not.toContain("claimTicket");
  });

  test("invites offer the web app and the TestFlight beta instead of a missing listing", async () => {
    vi.stubEnv("NUMA_SHARED_APP_STORE_URL", "");
    vi.stubEnv("NUMA_SHARED_TESTFLIGHT_URL", "https://testflight.apple.com/join/AbCd1234");
    vi.stubEnv("NUMA_SHARED_WEB_APP_URL", "https://shared.example.com/app/");
    const t = convexTest(schema, modules);
    await seedInvite(t, { code: "ABC123", potName: "Casa Mar" });

    const landing = await t.fetch("/join/abc-123?code=abc123");
    const body = await landing.text();
    expect(landing.status).toBe(200);
    expect(body).toContain('href="https://shared.example.com/app/join?code=ABC123">Open in your browser');
    expect(body).toContain('href="https://testflight.apple.com/join/AbCd1234">Get the iPhone app (TestFlight beta)');
    expect(body).not.toContain("apps.apple.com");
    expect(body).not.toContain("Casa Mar");

    // A code that isn't one is left out of the link rather than echoed.
    expect(await (await t.fetch(`/join/${"a".repeat(32)}?code=%3Cb%3E`)).text()).toContain('href="https://shared.example.com/app/join">');

    vi.stubEnv("NUMA_SHARED_TESTFLIGHT_URL", "https://example.com/join/AbCd1234");
    expect((await t.fetch("/join/abc-123")).status).toBe(503);
  });

  test("invites send people to the App Store once there is a listing, even with a beta link set", async () => {
    vi.stubEnv("NUMA_SHARED_TESTFLIGHT_URL", "https://testflight.apple.com/join/AbCd1234");
    const t = convexTest(schema, modules);
    await seedInvite(t, { code: "ABC123", potName: "Casa Mar" });

    const body = await (await t.fetch("/join/abc-123")).text();
    expect(body).toContain('href="https://apps.apple.com/app/id1234567890">Download on the App Store');
    expect(body).not.toContain("testflight.apple.com");
  });

  describe("invite pages by device", () => {
    const userAgents = {
      iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1",
      android: "Mozilla/5.0 (Linux; Android 16; Pixel 10) AppleWebKit/537.36 Chrome/142.0.0.0 Mobile Safari/537.36",
      desktop: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/142.0.0.0 Safari/537.36",
    };
    const token = "device-link-token-0123456789abcdef01234567";
    const landing = async (device: keyof typeof userAgents, path: string) => {
      const response = await convexTest(schema, modules).fetch(path, { headers: { "User-Agent": userAgents[device] } });
      return { csp: response.headers.get("content-security-policy"), body: await response.text() };
    };
    const buttons = (body: string) => [...body.matchAll(/<a class="(button[^"]*)"[^>]*>([^<]*)<\/a>/g)].map((m) => [m[1], m[2]]);

    beforeEach(() => {
      vi.stubEnv("NUMA_SHARED_APP_STORE_URL", "https://apps.apple.com/app/numa-shared/id6790012321");
      vi.stubEnv("NUMA_SHARED_WEB_APP_URL", "https://shared.example.com/app");
    });

    test("an iPhone gets the app first, with the invite kept in the banner and on the clipboard", async () => {
      const { body, csp } = await landing("iphone", `/join/${token}?code=test42`);
      const invite = `https://shared.example.com/join/${token}?code=TEST42`;
      expect(buttons(body)).toEqual([["button", "Get the app"], ["button secondary", "Open in your browser"]]);
      expect(body).toContain(`<meta name="apple-itunes-app" content="app-id=6790012321, app-argument=${invite}">`);
      expect(body).toContain(`data-copy="${invite}"`);
      expect(body).toContain("<strong>TEST42</strong>");
      expect(body).toContain("Already installed? Tap the link again.");
      expect(body).toContain("After installing, open the link again or type this code in Join.");

      const script = body.split("<script>")[1].split("</script>")[0];
      const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(script)));
      expect(csp).toContain(`script-src 'sha256-${btoa(String.fromCharCode(...digest))}'`);
      expect(csp).not.toContain("script-src 'unsafe-inline'");

      // Run the script as the page would: a tap copies the link, and a missing or refusing clipboard
      // doesn't get in the way of it.
      const tap = (navigator: unknown) => {
        let onClick: (() => void) | undefined;
        const button = {
          dataset: { copy: /data-copy="([^"]*)"/.exec(body)![1] },
          addEventListener: (type: string, listener: () => void) => { if (type === "click") onClick = listener; },
        };
        const page = { querySelector: (selector: string) => selector === "[data-copy]" ? button : null };
        new Function("document", "navigator", script)(page, navigator);
        onClick!.call(button);
      };
      const writeText = vi.fn(async () => {});
      tap({ clipboard: { writeText } });
      expect(writeText.mock.calls).toEqual([[invite]]);
      expect(() => tap({})).not.toThrow();
      const refused = vi.fn(async () => { throw new Error("NotAllowedError"); });
      expect(() => tap({ clipboard: { writeText: refused } })).not.toThrow();
      expect(refused).toHaveBeenCalledOnce();
    });

    test("Android gets the web app and no store", async () => {
      const { body, csp } = await landing("android", `/join/${token}?code=TEST42`);
      expect(buttons(body)).toEqual([["button", "Open in your browser"]]);
      expect(body).not.toMatch(/apps\.apple\.com|apple-itunes-app|install/i);
      expect(body).toContain("<strong>TEST42</strong>");
      expect(csp).not.toContain("script-src");
    });

    test("Android without a web app is not sent to a Join screen it can't reach", async () => {
      vi.stubEnv("NUMA_SHARED_WEB_APP_URL", "");
      const { body } = await landing("android", `/join/${token}?code=TEST42`);
      expect(buttons(body)).toEqual([]);
      expect(body).toContain("<strong>TEST42</strong>");
      expect(body).toContain("Joining on Android isn’t available right now. Open this link on an iPhone.");
      expect(body).not.toContain("in Join");
    });

    test("a desktop gets the web app first and the App Store second", async () => {
      const { body, csp } = await landing("desktop", `/join/${token}?code=TEST42`);
      expect(buttons(body)).toEqual([["button", "Open in your browser"], ["button secondary", "Download on the App Store"]]);
      expect(body).toContain("<strong>TEST42</strong>");
      expect(body).toContain("After installing, open the link again or type this code in Join.");
      expect(csp).not.toContain("script-src");
    });

    test("the invite link names the public address even without a web app, and never an unlisted one", async () => {
      vi.stubEnv("NUMA_SHARED_WEB_APP_URL", "");
      vi.stubEnv("NUMA_SHARED_WEB_ORIGINS", "https://shared.example.com");
      const from = async (origin: string) => await (await convexTest(schema, modules).fetch("/join/TEST42", {
        headers: { "User-Agent": userAgents.iphone, "x-numa-public-origin": origin },
      })).text();
      const listed = await from("https://shared.example.com");
      expect(listed).toContain("app-argument=https://shared.example.com/join/TEST42");
      expect(listed).toContain('data-copy="https://shared.example.com/join/TEST42"');
      expect(await from("https://evil.example")).not.toContain("evil.example");
    });

    test("details opened on the backend itself never hand out the backend's address", async () => {
      vi.stubEnv("NUMA_SHARED_WEB_APP_URL", "");
      const details = async () => {
        const t = convexTest(schema, modules);
        await seedInvite(t, { code: "LINK01", token, potName: "Casa Mar" });
        const response = await t.fetch(`/join/${token}?code=LINK01`, {
          method: "POST",
          headers: { "User-Agent": userAgents.iphone, "x-numa-public-origin": "http://127.0.0.1:3211" },
        });
        return await response.text();
      };

      vi.stubEnv("NUMA_SHARED_WEB_ORIGINS", "https://shared.example.com");
      const invite = `https://shared.example.com/join/${token}?code=LINK01`;
      const branded = await details();
      expect(branded).toContain(`app-argument=${invite}"`);
      expect(branded).toContain(`data-copy="${invite}"`);

      vi.stubEnv("NUMA_SHARED_WEB_ORIGINS", "");
      const unbranded = await details();
      expect(unbranded).toContain('content="app-id=6790012321"');
      expect(unbranded).toContain("Get the app");
      expect(unbranded).toContain("<strong>LINK01</strong>");
      expect(unbranded).not.toMatch(/app-argument|data-copy|127\.0\.0\.1/);
    });

    test("the backend's address is recognised however it is spelled in the settings", async () => {
      vi.stubEnv("CONVEX_SITE_URL", "https://steady-otter-123.convex.site");
      for (const spelling of [
        "https://steady-otter-123.convex.site:443",
        "https://steady-otter-123.convex.site:0443",
        "https://steady-otter-123.convex.site.",
        "https://steady-otter-123.convex.site..",
        "https://steady-otter-123.convex.site:8443",
        // Not the backend, but no address at all.
        "https://.",
      ]) {
        vi.stubEnv("NUMA_SHARED_WEB_APP_URL", "");
        vi.stubEnv("NUMA_SHARED_WEB_ORIGINS", spelling);
        const page = async () => await (await convexTest(schema, modules).fetch("/join/TEST42", {
          headers: { "User-Agent": userAgents.iphone, "x-numa-public-origin": spelling },
        })).text();
        const alone = await page();
        expect(alone, spelling).toContain('content="app-id=6790012321"');
        expect(alone, spelling).not.toMatch(/app-argument|data-copy|steady-otter/);

        // A public address listed after it is still the one handed out.
        vi.stubEnv("NUMA_SHARED_WEB_ORIGINS", `${spelling},https://shared.example.com:443`);
        const listed = await page();
        expect(listed, spelling).toContain('data-copy="https://shared.example.com/join/TEST42"');
        expect(listed, spelling).not.toContain("steady-otter");

        // Nor does the web app's setting let it through.
        vi.stubEnv("NUMA_SHARED_WEB_ORIGINS", "");
        vi.stubEnv("NUMA_SHARED_WEB_APP_URL", `${spelling}/app`);
        expect(await page(), spelling).not.toMatch(/app-argument|data-copy/);
      }
    });

    test("a code-only link keeps its code all the way into the web app", async () => {
      const { body } = await landing("iphone", "/join/test-42");
      expect(body).toContain('href="https://shared.example.com/app/join?code=TEST42"');
      expect(body).toContain('data-copy="https://shared.example.com/join/TEST42"');
    });
  });

  test("the web host's invite lookups are limited by the visitor's IP, and only with its secret", async () => {
    const secret = "made-up-proxy-secret-0123456789abcdef";
    const t = convexTest(schema, modules);
    await seedInvite(t, { code: "PROXY1", potName: "Casa Mar" });
    let n = 0;
    const lookUp = async (ip: string, presented: string | null = secret, prefix = "/proxied-join/") => {
      n += 1;
      return (await t.fetch(`${prefix}P${String(n).padStart(5, "0")}`, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "x-numa-client-ip": ip,
          ...(presented === null ? {} : { "x-numa-invite-proxy-secret": presented }),
        },
      })).status;
    };

    // No secret on this deployment: nobody can speak for a visitor.
    expect(await lookUp("203.0.113.1")).toBe(403);
    expect(await lookUp("203.0.113.1", "")).toBe(403);

    vi.stubEnv("NUMA_SHARED_INVITE_PROXY_SECRET", secret);
    expect(await lookUp("203.0.113.1", `${secret}x`)).toBe(403);
    expect(await lookUp("203.0.113.1", null)).toBe(403);
    expect(await lookUp("not an ip")).toBe(403);

    for (let attempt = 0; attempt < 20; attempt += 1) expect(await lookUp("203.0.113.1")).toBe(200);
    expect(await lookUp("203.0.113.1")).toBe(429);
    expect(await lookUp("2001:db8::1")).toBe(200);

    const details = await t.fetch("/proxied-join/PROXY1", {
      method: "POST",
      headers: { "x-numa-client-ip": "203.0.113.2", "x-numa-invite-proxy-secret": secret },
    });
    expect(await details.text()).toContain("Join Casa Mar");

    // The public route ignores a forwarded IP, even with the secret: changing it buys no more tries.
    for (let attempt = 0; attempt < 20; attempt += 1) expect(await lookUp(`198.51.100.${attempt}`, secret, "/join/")).toBe(200);
    expect(await lookUp("198.51.100.99", secret, "/join/")).toBe(429);
  });

  test("the web host's lookups of one code are limited across visitors, and a refused proof uses none", async () => {
    const secret = "made-up-proxy-secret-0123456789abcdef";
    vi.stubEnv("NUMA_SHARED_INVITE_PROXY_SECRET", secret);
    const t = convexTest(schema, modules);
    await seedInvite(t, { code: "HOT123", kind: "potLink" });
    const lookUp = async (visitor: number, presented = secret) => (await t.fetch("/proxied-join/HOT123", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "x-numa-client-ip": `203.0.113.${visitor}`,
        "x-numa-invite-proxy-secret": presented,
      },
    })).status;

    for (let attempt = 0; attempt < 25; attempt += 1) expect(await lookUp(1, "wrong")).toBe(403);
    for (let visitor = 1; visitor <= 10; visitor += 1) expect(await lookUp(visitor)).toBe(200);
    expect(await lookUp(11)).toBe(429);
  });

  test("the web app's origin, and only it, may call the endpoints it uses", async () => {
    vi.stubEnv("NUMA_SHARED_WEB_ORIGINS", "https://shared.example.com");
    const t = convexTest(schema, modules);
    const ok = await t.fetch("/auth/refresh", { method: "OPTIONS", headers: { Origin: "https://shared.example.com" } });
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://shared.example.com");
    expect((await t.fetch("/auth/refresh", { method: "OPTIONS", headers: { Origin: "https://evil.example" } })).status).toBe(403);

    const config = await t.fetch("/app-config", { headers: { Origin: "https://shared.example.com" } });
    expect(config.headers.get("access-control-allow-origin")).toBe("https://shared.example.com");
    const other = await t.fetch("/app-config", { headers: { Origin: "https://evil.example" } });
    expect(other.headers.get("access-control-allow-origin")).toBeNull();
    // Pages people open directly never get CORS headers.
    expect((await t.fetch("/privacy", { headers: { Origin: "https://shared.example.com" } })).headers.get("access-control-allow-origin")).toBeNull();
  });

  test("resolves a long-token link and its separate typed-code fallback", async () => {
    const t = convexTest(schema, modules);
    const token = "link-token-0123456789abcdef0123456789abcdef";
    await seedInvite(t, { code: "LINK01", token, potName: "Casa Mar" });

    const linkResponse = await t.fetch(`/join/${token}?code=LINK01`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "x-numa-shared-test-source": "long-link",
      },
    });
    await expect(linkResponse.json()).resolves.toMatchObject({
      status: "active",
      potName: "Casa Mar",
    });

    const codeResponse = await preview(t, "link-01", "typed-fallback");
    await expect(codeResponse.json()).resolves.toMatchObject({
      status: "active",
      potName: "Casa Mar",
    });

    const mismatched = await t.fetch(`/join/${token}?code=WRONG1`, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "x-numa-shared-test-source": "mismatched-code",
      },
    });
    await expect(mismatched.json()).resolves.toEqual({ status: "invalid" });
  });

  test("publishes the verified target schema as bounded JSON, not a bigint or another pot's schema", async () => {
    const t = convexTest(schema, modules);
    await seedInvite(t, { code: "GRP002", minimumReaderSchemaVersion: 2n });
    const response = await preview(t, "GRP002");
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "active", minimumReaderSchemaVersion: 2 });
  });

  test("reveals only limited active-invite detail and a short-lived opaque ticket", async () => {
    const t = convexTest(schema, modules);
    await seedInvite(t, { code: "ABC123", potName: "Casa Mar" });

    const response = await preview(t, "abc-123");
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const value = await response.json() as Record<string, unknown>;
    expect(value).toMatchObject({
      status: "active",
      kind: "perMember",
      potName: "Casa Mar",
      expiresAt: nowMillis + 86_400_000,
      minimumReaderSchemaVersion: 1,
    });
    expect(value.claimTicket).toEqual(expect.stringMatching(
      /^[A-Za-z0-9_-]+\.[0-9]+\.[A-Za-z0-9_-]{43}$/,
    ));
    expect(Object.keys(value).sort()).toEqual([
      "claimTicket",
      "expiresAt",
      "kind",
      "minimumReaderSchemaVersion",
      "potName",
      "status",
    ]);
    const serialized = JSON.stringify(value);
    expect(serialized).not.toContain("tokenHash");
    expect(serialized).not.toContain("pendingMemberId");
    expect(serialized).not.toContain("minorUnits");
  });

  test("returns calm non-active states without pot detail or a claim ticket", async () => {
    const t = convexTest(schema, modules);
    await seedInvite(t, {
      code: "EXP123",
      expiresAt: nowMillis - 1,
      potName: "Expired private name",
    });
    await seedInvite(t, {
      code: "REV123",
      status: "revoked",
      potName: "Revoked private name",
    });
    await seedInvite(t, {
      code: "USE123",
      status: "consumed",
      potName: "Used private name",
    });

    for (const [code, status] of [
      ["EXP123", "expired"],
      ["REV123", "revoked"],
      ["USE123", "used"],
      ["BAD123", "invalid"],
    ]) {
      const response = await preview(t, code);
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toEqual({ status });
    }
  });

  test("rate-limits both one source and distributed guesses at one code", async () => {
    const sourceLimited = convexTest(schema, modules);
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const code = `A${attempt.toString(36).toUpperCase().padStart(5, "0")}`;
      expect((await preview(sourceLimited, code, "one-source")).status).toBe(200);
    }
    const sourceBlocked = await preview(sourceLimited, "AZZZZZ", "one-source");
    expect(sourceBlocked.status).toBe(429);
    expect(sourceBlocked.headers.get("retry-after")).toBe("60");

    const codeLimited = convexTest(schema, modules);
    await seedInvite(codeLimited, { code: "HOT123", kind: "potLink" });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      expect((await preview(codeLimited, "HOT123", `distributed-${attempt}`)).status)
        .toBe(200);
    }
    expect((await preview(codeLimited, "HOT123", "distributed-blocked")).status)
      .toBe(429);
  });

  test("renders an active human preview without exposing the claim ticket", async () => {
    const t = convexTest(schema, modules);
    const token = "html-link-token-0123456789abcdef0123456789abcdef";
    await seedInvite(t, {
      code: "HTML12",
      token,
      kind: "potLink",
      potName: "Casa Mar",
    });

    const response = await t.fetch(`/join/${token}?code=HTML12`, {
      method: "POST",
      headers: { "x-numa-shared-test-source": "human-preview" },
    });
    const body = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(body).toContain("Casa Mar");
    expect(body).toContain("This link needs the household owner’s approval");
    expect(body).toContain("<strong>HTML12</strong>");
    expect(body).toContain("type this code in Join");
    expect(body).not.toContain("claimTicket");
    expect(body).not.toMatch(/[a-f0-9]{64}/);
  });

  test("serves configured privacy and support pages and fails closed without config", async () => {
    const t = convexTest(schema, modules);
    const privacy = await t.fetch("/privacy");
    const privacyBody = await privacy.text();
    expect(privacy.status).toBe(200);
    expect(privacyBody).toContain("Arseny &amp; Co");
    expect(privacyBody).toContain("Madrid, Spain");
    expect(privacyBody).toContain("privacy@example.com");
    expect(privacyBody).toContain("controller-approved Convex DPA transfer safeguard");
    expect(privacyBody).not.toContain("transfer safeguard..");
    expect(privacyBody).toContain("does not move money");
    expect(privacyBody).toContain("No advertising or cross-app tracking");

    const support = await t.fetch("/support");
    const supportBody = await support.text();
    expect(support.status).toBe(200);
    expect(supportBody).toContain("mailto:support@example.com");
    expect(supportBody).toContain("Numa Shared never moves money");
    expect(supportBody).toContain("Ask the household owner for a new invite");
    expect(supportBody).toContain("Editing corrects a record");
    expect(supportBody).toContain("Balances show who owes whom");
    expect(supportBody).toContain("transfer ownership before leaving");
    expect(supportBody).toContain("frozen, read-only local snapshot");
    expect(supportBody).toContain('href="/terms"');
    const deletion = supportBody.slice(supportBody.indexOf('id="delete-account"'), supportBody.indexOf("<h2>Contact</h2>"));
    expect(deletion).toContain("Sign in first, then Delete.");
    expect(deletion.indexOf("Open")).toBeLessThan(deletion.indexOf("Sign in first, then Delete."));
    expect(deletion).not.toContain("Review what will happen");
    expect(privacyBody).toContain("United States (US East, Virginia)");
    expect(privacyBody).toContain("Apple Push Notification service");
    expect(privacyBody).toContain('href="/terms"');
    const updates = privacyBody.slice(privacyBody.indexOf("<h2>App updates and diagnostics</h2>"), privacyBody.indexOf("<h2>AI agents you connect</h2>"));
    for (const phrase of [
      "Expo’s EAS Update service",
      "installation identifier",
      "without signing in",
      "fatal error",
      "no separate diagnostic-consent switch",
      'href="https://expo.dev/privacy"',
    ]) expect(updates).toContain(phrase);
    expect(privacyBody).toContain("Last updated 25 November 2026");
    expect(privacyBody).not.toContain("Crash diagnostics only under the build and consent settings disclosed in the app");
    // Agent access: who decides, what a connected agent reads and changes, who receives it, what
    // is kept, and how to stop it. Keep in step with docs/PRIVACY.md and docs/AGENT-ACCESS.md.
    const agents = privacyBody.slice(privacyBody.indexOf("<h2>AI agents you connect</h2>"), privacyBody.indexOf("<h2>Your choices and rights</h2>"));
    expect(agents.length).toBeGreaterThan(1000);
    for (const phrase of [
      "You can choose to connect an AI agent",
      "including titles, amounts, categories, notes",
      "add expenses and repayments, edit and void records, and manage the household",
      "A full-access connection starts with all three switches on",
      "A read-only connection cannot make changes",
      "The agent acts as you",
      "everyone in the household sees its changes under your name",
      "Recent versions of the Numa Shared app also show the agent’s name",
      "It can never delete your account, delete or leave a household, or remove a member",
      "Numa Shared never moves money",
      "its own terms and privacy policy apply",
      "one-way hashes",
      "The activity list never records amounts, names or what the agent was shown",
      "for at most 24 hours",
      "Settings, AI agents and choose Disconnect",
      "Deleting your account erases all your connections, tokens, activity and request ids",
    ]) expect(agents).toContain(phrase);
    expect(privacyBody).toContain("It cannot add, edit or manage a household");
    expect(privacyBody).not.toContain("It can only read");
    expect(privacyBody).not.toContain("—");

    const terms = await t.fetch("/terms");
    const termsBody = await terms.text();
    expect(terms.status).toBe(200);
    expect(termsBody).toContain("Terms of service");
    expect(termsBody).toContain("Arseny &amp; Co");
    expect(termsBody).toContain("never moves money");
    expect(termsBody).toContain("fifty euros (€50)");
    expect(termsBody).toContain("statutory rights as a consumer");
    expect(termsBody).toContain("law of Spain");
    expect(termsBody).toContain("mailto:support@example.com");

    vi.stubEnv("NUMA_SHARED_CONTROLLER_NAME", "");
    const unavailable = await t.fetch("/privacy");
    expect(unavailable.status).toBe(503);
    expect(await unavailable.text()).toBe("Numa Shared web configuration unavailable.");
  });

  test("serves the deployment build floor from the configuration document", async () => {
    const t = convexTest(schema, modules);
    const initial = await t.fetch("/app-config");
    expect(initial.status).toBe(200);
    await expect(initial.json()).resolves.toEqual({ minimumSupportedBuild: null });

    await t.mutation(setMinimumSupportedBuild, {
      minimumSupportedBuild: 42,
      now: nowMillis,
    });
    const configured = await t.fetch("/app-config");
    expect(configured.status).toBe(200);
    expect(configured.headers.get("cache-control")).toBe("no-store");
    await expect(configured.json()).resolves.toEqual({ minimumSupportedBuild: 42 });
  });
});
