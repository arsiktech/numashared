import { anyApi } from "convex/server";
import { v } from "convex/values";

import { httpAction, internalQuery, type ActionCtx } from "./_generated/server";
import { requireApprovedWriteTarget } from "./lib/deployment";
import {
  consumePrivacySafeRateLimits,
  proxiedRequestSource,
  trustedRequestSource,
} from "./lib/httpRateLimit";
import {
  hashInviteCode,
  isCanonicalInviteToken,
  normalizeInviteCode,
} from "./lib/inviteCode";
import {
  createInviteClaimTicket,
  readInviteTicketSecret,
} from "./lib/inviteTicket";
import { sha256Hex } from "./lib/hash";
import { PUBLIC_ORIGIN_HEADER, publicOrigins, siteOrigin } from "./lib/oauth";
import {
  aasaDocument,
  genericInviteHTML,
  homeAsset,
  inviteCopyScript,
  inviteDevice,
  invitePreviewHTML,
  marketingHTML,
  privacyHTML,
  readAasaConfiguration,
  readInvitePageConfiguration,
  readPrivacyPageConfiguration,
  readSupportPageConfiguration,
  supportHTML,
  termsHTML,
  type InviteVisit,
  type PublicInvitePreview,
} from "./lib/webContent";
import { sitemapXML, subpageTemplates } from "./lib/homePage.generated";

declare const process: { env: Record<string, string | undefined> };

type StoredInvitePreview =
  | { status: "invalid" | "expired" | "revoked" | "used" }
  | {
    status: "active";
    inviteId: string;
    kind: "perMember" | "potLink";
    potName: string | null;
    expiresAt: number;
    minimumReaderSchemaVersion: number;
  };

/** Where the shared.numaworth.com Worker looks an invite up for a visitor (see inviteResolveProxied). */
export const PROXIED_INVITE_PREFIX = "/proxied-join/";

type InviteCredential =
  | { kind: "code"; value: string; displayCode: string }
  | { kind: "token"; value: string; displayCode: string | null };

const htmlSecurityHeaders = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "Content-Type": "text/html; charset=utf-8",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

// The home page and the pages beside it may load their own same-origin script,
// font and images. Every other HTML route keeps htmlSecurityHeaders unchanged.
const marketingSecurityHeaders = {
  ...htmlSecurityHeaders,
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; font-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
};

function unavailableResponse(): Response {
  return new Response("Numa Shared web configuration unavailable.", {
    status: 503,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "text/plain; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function jsonResponse(
  value: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json; charset=utf-8",
      "Referrer-Policy": "no-referrer",
      "X-Content-Type-Options": "nosniff",
      ...extraHeaders,
    },
  });
}

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, { status, headers: htmlSecurityHeaders });
}

/** An invite page. Only when it carries the copy script does its policy allow one: that exact script. */
async function inviteResponse(body: string): Promise<Response> {
  const response = htmlResponse(body);
  if (body.includes("<script>")) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(inviteCopyScript));
    const hash = btoa(String.fromCharCode(...new Uint8Array(digest)));
    response.headers.set(
      "Content-Security-Policy",
      `${htmlSecurityHeaders["Content-Security-Policy"]}; script-src 'sha256-${hash}'`,
    );
  }
  return response;
}

function wantsJSON(request: Request): boolean {
  return request.headers.get("accept")?.toLowerCase().includes("application/json")
    ?? false;
}

function credentialFromRequest(request: Request): InviteCredential | null {
  const url = new URL(request.url);
  const prefix = url.pathname.startsWith(PROXIED_INVITE_PREFIX) ? PROXIED_INVITE_PREFIX : "/join/";
  const encoded = url.pathname.slice(prefix.length);
  if (encoded.length === 0 || encoded.length > 1_536 || encoded.includes("/")) {
    return null;
  }
  try {
    const value = decodeURIComponent(encoded);
    const code = normalizeInviteCode(value);
    if (code) return { kind: "code", value: code, displayCode: code };
    if (!isCanonicalInviteToken(value)) return null;
    const pairedCode = normalizeInviteCode(url.searchParams.get("code") ?? "");
    return { kind: "token", value, displayCode: pairedCode };
  } catch {
    return null;
  }
}

/** The host of an address, without the trailing dot DNS allows; undefined if it isn't a real name. */
function hostOf(value: string): string | undefined {
  try {
    const host = new URL(value).hostname.replace(/\.$/, "");
    return host.split(".").every(Boolean) ? host : undefined;
  } catch {
    return undefined;
  }
}

function inviteVisit(
  request: Request,
  credential: InviteCredential | null,
  webAppURL: string | undefined,
): InviteVisit {
  const url = new URL(request.url);
  const code = credential?.displayCode
    ?? normalizeInviteCode(url.searchParams.get("code") ?? "")
    ?? undefined;
  // The address the visitor sees: the Worker names it. Opened on the backend itself (the details
  // form can redirect here), the link still points at the branded address. The backend's own address
  // is never handed out: with no branded one configured there is no link, only the code.
  const own = hostOf(siteOrigin(process.env));
  const branded = (value: string | null | undefined) => {
    const host = hostOf(value ?? "");
    if (!host || host === own) return undefined;
    const { protocol, port } = new URL(value ?? "");
    return `${protocol}//${host}${port ? `:${port}` : ""}`;
  };
  const listed = publicOrigins(process.env).map(branded);
  const named = branded(request.headers.get(PUBLIC_ORIGIN_HEADER));
  const origin = named && listed.includes(named)
    ? named
    : branded(webAppURL) ?? listed.find(Boolean);
  let inviteURL: string | undefined;
  if (!origin) inviteURL = undefined;
  else if (credential?.kind === "code") inviteURL = `${origin}/join/${credential.value}`;
  else if (credential && code) inviteURL = `${origin}/join/${credential.value}?code=${code}`;
  return { device: inviteDevice(request.headers.get("user-agent")), code, inviteURL };
}

export const invitePreviewByCredentialHash = internalQuery({
  args: {
    credentialKind: v.union(v.literal("code"), v.literal("token")),
    credentialHash: v.string(),
    pairedCodeHash: v.optional(v.string()),
    now: v.number(),
  },
  handler: async (ctx, args): Promise<StoredInvitePreview> => {
    const matches = args.credentialKind === "code"
      ? await ctx.db
        .query("invites")
        .withIndex("by_code_hash", (index) =>
          index.eq("codeHash", args.credentialHash),
        )
        .take(2)
      : await ctx.db
        .query("invites")
        .withIndex("by_token_hash", (index) =>
          index.eq("tokenHash", args.credentialHash),
        )
        .take(2);
    if (matches.length !== 1) return { status: "invalid" };
    const invite = matches[0];
    if (
      args.credentialKind === "token"
      && (!args.pairedCodeHash || args.pairedCodeHash !== invite.codeHash)
    ) {
      return { status: "invalid" };
    }
    if (invite.status === "revoked") return { status: "revoked" };
    if (invite.status === "consumed") return { status: "used" };
    if (invite.expiresAt <= args.now) return { status: "expired" };
    const pot = await ctx.db
      .query("pots")
      .withIndex("by_pot_id", (index) => index.eq("potId", invite.potId))
      .unique();
    if (!pot || pot.minimumReaderSchemaVersion < 1n || pot.minimumReaderSchemaVersion > 65535n) {
      return { status: "invalid" };
    }
    return {
      status: "active",
      inviteId: invite.inviteId,
      kind: invite.kind,
      potName: pot.name ?? null,
      expiresAt: invite.expiresAt,
      minimumReaderSchemaVersion: Number(pot.minimumReaderSchemaVersion),
    };
  },
});

export const aasa = httpAction(async () => {
  try {
    const document = aasaDocument(readAasaConfiguration(process.env));
    return new Response(JSON.stringify(document), {
      status: 200,
      headers: {
        "Cache-Control": "public, max-age=300",
        "Content-Type": "application/json; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return unavailableResponse();
  }
});

export const marketing = httpAction(async () => {
  try {
    return new Response(
      marketingHTML(readSupportPageConfiguration(process.env), readInvitePageConfiguration(process.env)),
      { status: 200, headers: marketingSecurityHeaders },
    );
  } catch {
    return unavailableResponse();
  }
});

/** The pages beside the home page (comparison, calculator, changelog), one per exact path. */
export const marketingSubpage = httpAction(async (_ctx, request) => {
  try {
    const template = subpageTemplates[new URL(request.url).pathname];
    if (!template) return unavailableResponse();
    return new Response(
      marketingHTML(readSupportPageConfiguration(process.env), readInvitePageConfiguration(process.env), template),
      { status: 200, headers: marketingSecurityHeaders },
    );
  } catch {
    return unavailableResponse();
  }
});

export const sitemap = httpAction(async () => new Response(sitemapXML, {
  status: 200,
  headers: {
    "Cache-Control": "public, max-age=3600",
    "Content-Type": "application/xml; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  },
}));

export const marketingAsset = httpAction(async (_ctx, request) => {
  const name = new URL(request.url).pathname.slice("/assets/".length);
  const asset = homeAsset(name);
  if (!asset) {
    return new Response("Not found.", {
      status: 404,
      headers: {
        "Cache-Control": "no-store",
        "Content-Type": "text/plain; charset=utf-8",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  return new Response(asset.body, {
    status: 200,
    headers: {
      // Asset URLs carry a content hash in the page, so a day is safe.
      "Cache-Control": "public, max-age=86400",
      "Content-Type": asset.type,
      "Cross-Origin-Resource-Policy": "same-origin",
      "X-Content-Type-Options": "nosniff",
    },
  });
});

export const inviteLanding = httpAction(async (_ctx, request) => {
  try {
    // The code comes from the link itself (/join/<token>?code=<CODE> or /join/<CODE>); showing it
    // back looks nothing up and reveals nothing new.
    const configuration = readInvitePageConfiguration(process.env);
    return await inviteResponse(genericInviteHTML(
      configuration,
      inviteVisit(request, credentialFromRequest(request), configuration.webAppURL),
    ));
  } catch {
    return unavailableResponse();
  }
});

async function resolveInvite(
  ctx: ActionCtx,
  request: Request,
  readSource: () => Promise<string>,
): Promise<Response> {
  const asJSON = wantsJSON(request);
  try {
    requireApprovedWriteTarget();
    const now = Date.now();
    const credential = credentialFromRequest(request);
    const secret = readInviteTicketSecret(process.env);
    const source = await readSource();
    const rateLimit = await consumePrivacySafeRateLimits(ctx, secret, [
      {
        namespace: "invite-preview-source",
        value: source,
        limit: 20n,
        windowMillis: 60_000,
      },
      {
        namespace: "invite-preview-code",
        value: credential
          ? `credential:${credential.displayCode ?? credential.value}`
          : "invalid",
        limit: 10n,
        windowMillis: 60_000,
      },
    ], now);
    if (!rateLimit.allowed) {
      const retryAfterSeconds = Math.max(1, Math.ceil(rateLimit.retryAfterMillis / 1_000));
      if (asJSON) {
        return jsonResponse(
          { status: "rateLimited" },
          429,
          { "Retry-After": String(retryAfterSeconds) },
        );
      }
      return new Response("Please wait and try again.", {
        status: 429,
        headers: {
          ...htmlSecurityHeaders,
          "Content-Type": "text/plain; charset=utf-8",
          "Retry-After": String(retryAfterSeconds),
        },
      });
    }

    let preview: StoredInvitePreview = { status: "invalid" };
    if (credential) {
      preview = await ctx.runQuery(anyApi.web.invitePreviewByCredentialHash, {
        credentialKind: credential.kind,
        credentialHash: credential.kind === "code"
          ? await hashInviteCode(credential.value, secret)
          : await sha256Hex(credential.value),
        ...(credential.kind === "token" && credential.displayCode
          ? { pairedCodeHash: await hashInviteCode(credential.displayCode, secret) }
          : {}),
        now,
      }) as StoredInvitePreview;
    }
    if (preview.status !== "active") {
      if (asJSON) return jsonResponse(preview);
      const configuration = readInvitePageConfiguration(process.env);
      return await inviteResponse(invitePreviewHTML(
        preview,
        configuration,
        inviteVisit(request, credential, configuration.webAppURL),
      ));
    }

    const publicPreview: PublicInvitePreview = {
      status: "active",
      kind: preview.kind,
      potName: preview.potName,
      expiresAt: preview.expiresAt,
    };
    if (!asJSON) {
      const configuration = readInvitePageConfiguration(process.env);
      return await inviteResponse(invitePreviewHTML(
        publicPreview,
        configuration,
        inviteVisit(request, credential, configuration.webAppURL),
      ));
    }
    return jsonResponse({
      ...publicPreview,
      minimumReaderSchemaVersion: preview.minimumReaderSchemaVersion,
      claimTicket: await createInviteClaimTicket(preview.inviteId, now, secret),
    });
  } catch {
    return unavailableResponse();
  }
}

export const inviteResolve = httpAction(async (ctx, request) =>
  await resolveInvite(ctx, request, () => trustedRequestSource(ctx, request)));

/**
 * The same lookup for the Worker, counted against the visitor it names. It has its own address so
 * that a backend without it (an older deploy or a rollback) answers 404 instead of counting every
 * visitor as the Worker. On 403 or 404 the Worker sends the visitor to /join/ here directly.
 */
export const inviteResolveProxied = httpAction(async (ctx, request) => {
  const source = proxiedRequestSource(request);
  if (source === null) return jsonResponse({ status: "proxyNotVerified" }, 403);
  return await resolveInvite(ctx, request, async () => source);
});

export const privacy = httpAction(async () => {
  try {
    return htmlResponse(privacyHTML(readPrivacyPageConfiguration(process.env)));
  } catch {
    return unavailableResponse();
  }
});

export const support = httpAction(async () => {
  try {
    return htmlResponse(supportHTML(readSupportPageConfiguration(process.env)));
  } catch {
    return unavailableResponse();
  }
});

export const terms = httpAction(async () => {
  try {
    return htmlResponse(termsHTML(readPrivacyPageConfiguration(process.env), readSupportPageConfiguration(process.env)));
  } catch {
    return unavailableResponse();
  }
});

export const appConfiguration = httpAction(async (ctx) => {
  try {
    const configuration = await ctx.runQuery(anyApi.configuration.current, {});
    return jsonResponse(configuration);
  } catch {
    return unavailableResponse();
  }
});
