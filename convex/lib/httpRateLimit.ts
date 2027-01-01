import { anyApi } from "convex/server";

import type { ActionCtx } from "../_generated/server";
import { hashIdentityRateKey, IdentityError } from "./identity";
import { constantTimeEqual } from "./jwt";

declare const process: { env: Record<string, string | undefined> };

export interface RateLimitResult {
  allowed: boolean;
  retryAfterMillis: number;
}

export type PrivacySafeRateLimitPolicy = {
  namespace: string;
  value: string;
  limit: bigint;
  windowMillis: number;
};

export async function trustedRequestSource(
  ctx: ActionCtx,
  request: Request,
): Promise<string> {
  try {
    const metadata = await ctx.meta.getRequestMetadata();
    if (metadata.ip) return metadata.ip;
  } catch {
    // convex-test does not currently implement request metadata. The fallback
    // is restricted to disposable anonymous-local deployments; production
    // fails closed rather than collapsing users into one exhaustible bucket.
  }
  if (process.env.NUMA_SHARED_DEPLOYMENT_CLASS === "anonymous-local") {
    const testSource = request.headers.get("x-numa-shared-test-source");
    if (testSource && /^[A-Za-z0-9._-]{1,64}$/.test(testSource)) {
      return `anonymous-local:${testSource}`;
    }
    return "anonymous-local-request-source";
  }
  throw new IdentityError("REQUEST_SOURCE_UNAVAILABLE", 503);
}

export const PROXY_SECRET_HEADER = "x-numa-invite-proxy-secret";
export const PROXY_CLIENT_IP_HEADER = "x-numa-client-ip";

/**
 * Who is looking up an invite. The shared.numaworth.com Worker may look one up on a visitor's behalf
 * and name their IP, but only with the secret it shares with this deployment. A request that claims
 * to be the Worker and can't prove it is refused (null), never counted against the Worker's own IP:
 * that would put every visitor in one bucket. Without the secret header the forwarded IP is ignored.
 */
export async function inviteRequestSource(
  ctx: ActionCtx,
  request: Request,
): Promise<string | null> {
  const presented = request.headers.get(PROXY_SECRET_HEADER);
  if (presented === null) return await trustedRequestSource(ctx, request);
  const expected = process.env.NUMA_SHARED_INVITE_PROXY_SECRET ?? "";
  const ip = request.headers.get(PROXY_CLIENT_IP_HEADER)?.trim() ?? "";
  if (
    expected.length < 32
    || !constantTimeEqual(presented, expected)
    || !/^[0-9a-f.:]{3,45}$/i.test(ip)
  ) return null;
  return ip;
}

export async function consumePrivacySafeRateLimits(
  ctx: ActionCtx,
  tokenHashSecret: string,
  policies: readonly PrivacySafeRateLimitPolicy[],
  nowMillis: number,
): Promise<RateLimitResult> {
  const buckets = await Promise.all(policies.map(async (policy) => ({
    bucketKey: await hashIdentityRateKey(
      policy.namespace,
      policy.value,
      tokenHashSecret,
    ),
    limit: policy.limit,
    windowMillis: policy.windowMillis,
  })));
  await ctx.runMutation(anyApi.authSessions.deleteExpiredIdentityRateLimits, {
    now: nowMillis,
  });
  return await ctx.runMutation(anyApi.authSessions.consumeIdentityRateLimits, {
    buckets,
    now: nowMillis,
  }) as RateLimitResult;
}

export async function consumeTrustedSourceRateLimit(
  ctx: ActionCtx,
  sourceIP: string,
  tokenHashSecret: string,
  namespace: string,
  limit: bigint,
  errorCode: string,
  nowMillis: number,
): Promise<void> {
  const rateLimit = await consumePrivacySafeRateLimits(
    ctx,
    tokenHashSecret,
    [{ namespace, value: sourceIP, limit, windowMillis: 60_000 }],
    nowMillis,
  );
  if (!rateLimit.allowed) throw new IdentityError(errorCode, 429);
}
