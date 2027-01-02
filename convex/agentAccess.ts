// Access for an AI agent.
//
// An agent connects in one of two ways:
// - OAuth (convex/agentOAuth.ts): the person adds the MCP address to Claude, ChatGPT or Cursor and
//   approves it on the "Connect to Numa Shared" page. This is the normal way.
// - A secret link: the person taps "Copy setup prompt" in Settings. The phone or browser makes a
//   random secret, puts the link in a prompt for the agent and sends only its SHA-256 here. The
//   app asks for all households; `potId` still limits a link to one, for older app versions.
// Either way the agent calls POST /mcp (convex/agentMcp.ts) and can read what that person can
// read: the households they belong to, the people in them, balances and records. Three switches per
// connection let it also write as that person (convex/agentWrites.ts): add expenses and repayments,
// edit and void records, manage the household. New connections start with all three on; the
// person turns any off in Settings, AI agents. Numa Shared never moves money. The person can see
// what the agent did and disconnect it at any time.
import { v } from "convex/values";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalMutation, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { fail, requireActiveMembership, requireSession } from "./lib/access";
import { requireApprovedWriteTarget } from "./lib/deployment";

export type AgentPermissions = Doc<"agentConnections">["permissions"] & {};
export type AgentSwitch = keyof AgentPermissions;
/**
 * What a new OAuth connection may do: everything an agent can do (owner decision, Phase 2). A
 * setup-prompt connection gets the switches the app sends (`connect`).
 */
export const defaultAgentPermissions: AgentPermissions = { addRecords: true, editRecords: true, manageHousehold: true };
/** A connection made before writes existed: read-only until the person switches something on. */
export const readOnlyAgentPermissions: AgentPermissions = { addRecords: false, editRecords: false, manageHousehold: false };
export const permissionsOf = (row: Pick<Doc<"agentConnections">, "permissions" | "readOnly">): AgentPermissions =>
  row.readOnly ? readOnlyAgentPermissions : row.permissions ?? readOnlyAgentPermissions;

export const maximumAgents = 5;
/** Calls per agent per minute: generous for a conversation, low enough to stop a runaway loop. */
export const callsPerMinute = 60;
const activityKeepMillis = 90 * 24 * 3_600_000;
const activityListLimit = 50;

const keyHashPattern = /^[0-9a-f]{64}$/;

const switchesValidator = v.object({ addRecords: v.boolean(), editRecords: v.boolean(), manageHousehold: v.boolean() });

/**
 * Connects an agent. The secret never reaches the server; only its hash does. The switches are the
 * ones the app sends, after showing them on screen. An app from before writes sends none and told
 * the person the access is read-only, so its connections stay read-only.
 */
export const connect = mutation({
  args: {
    name: v.string(),
    keyHash: v.string(),
    keyHint: v.string(),
    potId: v.optional(v.string()),
    readOnly: v.optional(v.literal(true)),
    permissions: v.optional(switchesValidator),
  },
  handler: async (ctx, args) => {
    requireApprovedWriteTarget();
    const { account } = await requireSession(ctx);
    if (!keyHashPattern.test(args.keyHash)) fail("AGENT_KEY_INVALID");
    if (args.potId !== undefined) await requireActiveMembership(ctx, args.potId, account._id);
    const active = (await ctx.db.query("agentConnections")
      .withIndex("by_account", (q) => q.eq("accountId", account._id))
      .collect()).filter((row) => row.revokedAt === undefined);
    if (active.length >= maximumAgents) fail("TOO_MANY_AGENTS");
    if (await ctx.db.query("agentConnections")
      .withIndex("by_key_hash", (q) => q.eq("keyHash", args.keyHash)).first()) {
      fail("AGENT_KEY_INVALID");
    }
    const now = Date.now();
    const id = await ctx.db.insert("agentConnections", {
      accountId: account._id,
      name: args.name.trim().slice(0, 60) || "My agent",
      keyHash: args.keyHash,
      keyHint: args.keyHint.slice(0, 12),
      ...(args.potId === undefined ? {} : { potId: args.potId }),
      ...(args.readOnly ? { readOnly: true as const } : {}),
      permissions: permissionsOf(args),
      createdAt: now,
      windowStartedAt: now,
      windowCount: 0,
    });
    return { id };
  },
});

/** The person's connected agents, without anything that could be used to act as them. */
export const listMine = query({
  args: {},
  handler: async (ctx) => {
    const { account } = await requireSession(ctx);
    const rows = await ctx.db.query("agentConnections")
      .withIndex("by_account", (q) => q.eq("accountId", account._id))
      .collect();
    return rows
      .filter((row) => row.revokedAt === undefined)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((row) => ({
        id: row._id,
        name: row.name,
        kind: row.clientId === undefined ? "link" as const : "oauth" as const,
        hint: row.keyHint ?? null,
        potId: row.potId ?? null,
        ...(row.readOnly ? { readOnly: true as const } : {}),
        permissions: permissionsOf(row),
        createdAt: row.createdAt,
        lastUsedAt: row.lastUsedAt ?? null,
      }));
  },
});

const knownClients: Array<[RegExp, string]> = [
  [/claude[-_ ]?code/i, "Claude Code"],
  [/codex/i, "Codex"],
  [/cursor/i, "Cursor"],
  [/hermes/i, "Hermes"],
  [/claude/i, "Claude"],
  [/chatgpt|openai/i, "ChatGPT"],
];

/** "Claude Code" for "claude-code"; other names cleaned to plain short text, or null. */
export function clientLabel(name: string): string | null {
  for (const [pattern, label] of knownClients) if (pattern.test(name)) return label;
  const clean = name.replace(/[^\p{L}\p{N} ._-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 40);
  return clean.length >= 2 ? clean : null;
}

/**
 * A setup-prompt connection starts as "Agent, 9 Nov 2026". The first time the agent introduces
 * itself (MCP initialize, clientInfo), the connection takes its name, so Settings and the history
 * ("You via Claude Code") say which agent it is. A name the person sees once is never changed again.
 */
export const nameFromClient = internalMutation({
  args: { connectionId: v.id("agentConnections"), clientName: v.string() },
  handler: async (ctx, { connectionId, clientName }) => {
    const row = await ctx.db.get(connectionId);
    if (!row || row.clientId !== undefined || row.revokedAt !== undefined || !/^Agent, /.test(row.name)) return null;
    const label = clientLabel(clientName.slice(0, 100));
    if (label) await ctx.db.patch(connectionId, { name: label });
    return null;
  },
});

/** Turns one of a connection's write switches on or off. The agent's next call follows it. */
export const setPermission = mutation({
  args: {
    id: v.id("agentConnections"),
    permission: v.union(v.literal("addRecords"), v.literal("editRecords"), v.literal("manageHousehold")),
    allowed: v.boolean(),
  },
  handler: async (ctx, args) => {
    requireApprovedWriteTarget();
    const { account } = await requireSession(ctx);
    const row = await ctx.db.get(args.id);
    if (!row || row.accountId !== account._id || row.revokedAt !== undefined) fail("AGENT_NOT_FOUND");
    if (row.readOnly) fail("AGENT_READ_ONLY");
    const permissions = { ...permissionsOf(row), [args.permission]: args.allowed };
    await ctx.db.patch(args.id, { permissions });
    return { permissions };
  },
});

const tokenDeleteBatch = 500;
/** Token batches one mutation deletes before it hands the rest to a scheduled follow-up. */
export const tokenDeleteBatchesPerRun = 4;

/** Deletes a connection's OAuth tokens in batches; schedules itself when more are left. */
async function deleteConnectionTokens(ctx: MutationCtx, connectionId: Id<"agentConnections">) {
  for (let round = 0; round < tokenDeleteBatchesPerRun; round += 1) {
    const tokens = await ctx.db.query("oauthTokens")
      .withIndex("by_connection", (q) => q.eq("connectionId", connectionId))
      .take(tokenDeleteBatch);
    for (const token of tokens) await ctx.db.delete(token._id);
    if (tokens.length < tokenDeleteBatch) return;
  }
  await ctx.scheduler.runAfter(0, internal.agentAccess.finishClosing, { connectionId });
}

export const finishClosing = internalMutation({
  args: { connectionId: v.id("agentConnections") },
  handler: async (ctx, { connectionId }) => {
    await deleteConnectionTokens(ctx, connectionId);
    return null;
  },
});

/**
 * Closes a connection and deletes its OAuth tokens. Used by Disconnect and by replay detection.
 * `revokedAt` stops every token at once; the rows go in batches, later ones in a follow-up.
 */
export async function closeConnection(ctx: MutationCtx, connectionId: Id<"agentConnections">, now: number) {
  const row = await ctx.db.get(connectionId);
  if (row && row.revokedAt === undefined) await ctx.db.patch(connectionId, { revokedAt: now });
  await deleteConnectionTokens(ctx, connectionId);
}

/** Disconnects an agent at once: its secret or tokens stop working on the next call. */
export const disconnect = mutation({
  args: { id: v.id("agentConnections") },
  handler: async (ctx, { id }) => {
    requireApprovedWriteTarget();
    const { account } = await requireSession(ctx);
    const row = await ctx.db.get(id);
    if (!row || row.accountId !== account._id) fail("AGENT_NOT_FOUND");
    await closeConnection(ctx, id, Date.now());
    return null;
  },
});

/** The latest things connected agents did, newest first. */
export const recentActivity = query({
  args: {},
  handler: async (ctx) => {
    const { account } = await requireSession(ctx);
    const rows = await ctx.db.query("agentActivity")
      .withIndex("by_account", (q) => q.eq("accountId", account._id))
      .order("desc")
      .take(activityListLimit);
    const names = new Map<string, string>();
    for (const row of rows) {
      const key = String(row.connectionId);
      if (!names.has(key)) names.set(key, (await ctx.db.get(row.connectionId))?.name ?? "Disconnected agent");
    }
    return rows.map((row) => ({
      id: row._id,
      agent: names.get(String(row.connectionId))!,
      tool: row.tool,
      ok: row.ok,
      at: row.at,
    }));
  },
});

export type AgentAuth =
  | { ok: true; accountId: Id<"accounts">; connectionId: Id<"agentConnections">; potId: string | null; readOnly: boolean }
  | { ok: false; reason: "unknown" | "expired" | "disconnected" | "account" | "limited" };

/** The same account checks as requireSession: not being deleted, Apple authorization not revoked. */
export async function accountIsUsable(ctx: QueryCtx | MutationCtx, accountId: Id<"accounts">): Promise<boolean> {
  const account = await ctx.db.get(accountId);
  if (!account || account.deletionStartedAt !== undefined) return false;
  const authorization = await ctx.db.query("appleAuthorizations")
    .withIndex("by_account", (q) => q.eq("accountId", accountId))
    .unique();
  return authorization?.revokedAt === undefined;
}

/**
 * Checks an agent's credential on every call, and counts the call. The credential is either an
 * OAuth access token issued for one of this server's own MCP addresses (`resources`) or a secret
 * link's secret. Only its SHA-256 arrives here.
 */
export const authenticate = internalMutation({
  // linkOnly: the credential came from the URL path, where only secret-link secrets are accepted.
  args: { tokenHash: v.string(), resources: v.array(v.string()), linkOnly: v.optional(v.boolean()) },
  handler: async (ctx, { tokenHash, resources, linkOnly }): Promise<AgentAuth> => {
    const now = Date.now();
    let row: Doc<"agentConnections"> | null;
    const token = linkOnly ? null : await ctx.db.query("oauthTokens")
      .withIndex("by_token_hash", (q) => q.eq("tokenHash", tokenHash))
      .unique();
    if (token) {
      if (token.kind !== "access" || !resources.includes(token.resource)) return { ok: false, reason: "unknown" };
      if (token.expiresAt <= now) return { ok: false, reason: "expired" };
      row = await ctx.db.get(token.connectionId);
    } else {
      row = await ctx.db.query("agentConnections")
        .withIndex("by_key_hash", (q) => q.eq("keyHash", tokenHash))
        .unique();
    }
    if (!row) return { ok: false, reason: "unknown" };
    if (row.revokedAt !== undefined) return { ok: false, reason: "disconnected" };
    if (!(await accountIsUsable(ctx, row.accountId))) return { ok: false, reason: "account" };
    const windowMillis = 60_000;
    const fresh = now - row.windowStartedAt >= windowMillis;
    if (!fresh && row.windowCount >= callsPerMinute) return { ok: false, reason: "limited" };
    await ctx.db.patch(row._id, {
      windowStartedAt: fresh ? now : row.windowStartedAt,
      windowCount: fresh ? 1 : row.windowCount + 1,
      lastUsedAt: now,
    });
    return { ok: true, accountId: row.accountId, connectionId: row._id, potId: row.potId ?? null, readOnly: !!row.readOnly };
  },
});

/**
 * Notes one tool call for the person's activity list: the tool and whether it was answered or
 * refused, nothing else. Drops entries older than 90 days.
 */
export const record = internalMutation({
  args: {
    connectionId: v.id("agentConnections"),
    accountId: v.id("accounts"),
    tool: v.string(),
    ok: v.boolean(),
  },
  handler: async (ctx, args) => {
    const now = Date.now();
    await ctx.db.insert("agentActivity", {
      accountId: args.accountId,
      connectionId: args.connectionId,
      tool: args.tool.slice(0, 60),
      ok: args.ok,
      at: now,
    });
    const oldest = await ctx.db.query("agentActivity")
      .withIndex("by_account", (q) => q.eq("accountId", args.accountId))
      .order("asc")
      .first();
    if (oldest && oldest.at < now - activityKeepMillis) await ctx.db.delete(oldest._id);
    return null;
  },
});
