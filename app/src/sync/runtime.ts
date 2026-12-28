// Connects the household store to the backend while signed in. A live subscription to the list of
// your households wakes sync whenever anyone records something; a short timer sends events whose
// undo window has closed; coming back to the app catches up. One sync runs at a time.
import { ConvexClient } from 'convex/browser';
import { AppState, Platform } from 'react-native';
import { useSyncExternalStore } from 'react';
import type { Household, ID } from '../core/types';
import { ALL_ON, type AgentPermission, type AgentPermissions } from '../features/agents/permissions';
import { claimParked, flushPersistence, forgetAccount, getState, persistSyncSetup, putHousehold, refreshLocalState, removeHousehold, showAccount, switchHousehold } from '../store/store';
import { previewDeletion, runDeletion, type DeletionDeps, type DeletionPreview } from './accountDeletion';
import { accessToken, currentSession, forgetSession, loadSession, post, readDeletion, writeDeletion, signInWithApple, signInWithGoogle, signOutSession, subscribeSession } from './auth';
import { CONVEX_URL, PUBLIC_SITE_URL, SITE_URL } from './config';
import { refreshContract } from './contract';
import {
  base64url, isFrozenPot, inviteUsable, INVITE_RECHECK_MS,
  addPersonOnline, adoptPots, deleteHouseholdOnline, removePersonOnline, claimInvite, claimInviteWithRecheck, failureOf, flush, issueInvites, leaveOnline, promote, pull,
  regroupOnline, renameOnline, resolveInvite, resume, retryReasons, SEND_DELAY_MS,
  type Access, type Backend, type InvitePreview, type PotSummary,
} from './engine';

// ---------- status for the UI ----------

export type SyncStatus = {
  signedIn: boolean;
  connected: boolean;
  /** Something is on its way to the server. */
  busy: boolean;
  /** Households whose uploads wait because this account sent its hourly maximum. */
  throttled?: string;
  /** The last sync attempt failed for a reason worth showing (network trouble is not). */
  lastError?: string;
  /** Households fully pulled at least once since launch. */
  ready: boolean;
};

let status: SyncStatus = { signedIn: false, connected: false, busy: false, ready: false };
const statusListeners = new Set<() => void>();
function setStatus(patch: Partial<SyncStatus>) {
  const next = { ...status, ...patch };
  if (Object.keys(next).every((k) => next[k as keyof SyncStatus] === status[k as keyof SyncStatus])) return;
  status = next;
  for (const l of statusListeners) l();
}
export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(
    (l) => { statusListeners.add(l); return () => { statusListeners.delete(l); }; },
    () => status, () => status,
  );
}

// ---------- the Convex client ----------

const fnName = Symbol.for('functionName');
const ref = (name: string) => ({ [fnName]: name }) as never;

let client: ConvexClient | null = null;
let connectedAccountId: string | null = null;
let unsubscribePots: (() => void) | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

const backend: Backend = {
  query: (name, args) => {
    if (!client) return Promise.reject(new Error('NOT_SIGNED_IN'));
    return client.query(ref(name), args as never) as Promise<never>;
  },
  mutation: (name, args) => {
    if (!client) return Promise.reject(new Error('NOT_SIGNED_IN'));
    return client.mutation(ref(name), args as never) as Promise<never>;
  },
};

const access: Access = {
  beforeDispatch: () => refreshLocalState(),
  get: (id) => getState().households.find((h) => h.id === id),
  // Every shared copy records the account it belongs to (see showAccount).
  put: (h) => {
    const accountId = currentSession()?.accountId;
    putHousehold(h.sync && !h.sync.accountId && accountId ? { ...h, sync: { ...h.sync, accountId } } : h);
  },
  remove: (id) => removeHousehold(id),
  all: () => getState().households,
};

const synced = () => getState().households.filter((h) => h.sync);

// A subscription wake-up can arrive while the Share button is still awaiting
// the same promotion. Both callers need the result of that one request.
const promotions = new Map<ID, Promise<void>>();
function promoteOnce(id: ID): Promise<void> {
  const key = access.get(id)?.sync?.setup?.renameEventId;
  if (!key) return Promise.resolve();
  const pending = promotions.get(key);
  if (pending) return pending;
  const request = promote(backend, access, id).finally(() => promotions.delete(key));
  promotions.set(key, request);
  return request;
}

// ---------- one sync at a time ----------

let running: Promise<void> | null = null;
let again = false;
let latestPots: PotSummary[] | null = null;
const inviteChecks = new Map<ID, number>();
const CONTRACT_TTL_MS = 5 * 60_000;
let contractCheckedAt = 0;
let retryAfter = 0;
let retryStreak = 0;

/** Runs a full sync now, or right after the one in progress. */
export function requestSync(): Promise<void> {
  if (!client) return Promise.resolve();
  if (running) { again = true; return running; }
  running = (async () => {
    do {
      again = false;
      await syncOnce();
    } while (again && client);
  })().finally(() => { running = null; });
  return running;
}

async function syncOnce() {
  setStatus({ busy: true });
  let lastError: string | undefined;
  let hadRetryable = false;
  try {
    if (Date.now() - contractCheckedAt >= CONTRACT_TTL_MS) {
      await refreshContract(SITE_URL);
      contractCheckedAt = Date.now();
    }
    const pots = latestPots ?? await backend.query<PotSummary[]>('pots:listMyPots', {});
    latestPots = null;
    const accountId = currentSession()?.accountId;
    if (accountId) claimParked(accountId, pots.map((p) => p.potId));
    await adoptPots(backend, access, pots);
    for (const h of synced()) {
      const pot = pots.find((p) => p.potId === h.id);
      try {
        if (h.sync!.setup) await promoteOnce(h.id);
        if (!pot && !h.sync!.setup) continue; // no longer a member: keep the local copy readable
        if (pot && (Number(pot.lastSequence) > h.sync!.lastSeq || Number(pot.lastTextRevision) > h.sync!.lastTextRev)) {
          await pull(backend, access, h.id, { archived: isFrozenPot(pot) });
        }
        if (pot && isFrozenPot(pot)) continue;
        const flushed = await flush(backend, access, h.id);
        if (flushed === 'retry') hadRetryable = true;
        if (h.sync!.role === 'owner' && Date.now() - (inviteChecks.get(h.id) ?? 0) >= INVITE_RECHECK_MS) {
          inviteChecks.set(h.id, Date.now());
          await issueInvites(backend, access, h.id);
        }
      } catch (e) {
        const f = failureOf(e);
        if (f.retryable) hadRetryable = true;
        else lastError = f.code;
      }
    }
    const throttled = synced().filter((h) => retryReasons.get(h.id)?.endsWith('RATE_LIMITED')).map((h) => h.id).join(',');
    if (hadRetryable || throttled) {
      retryStreak = Math.min(retryStreak + 1, 5);
      retryAfter = Date.now() + (throttled ? 60_000 : Math.min(60_000, 2_000 * 2 ** retryStreak));
    } else {
      retryStreak = 0;
      retryAfter = 0;
    }
    setStatus({ busy: false, ready: true, lastError, throttled: throttled || undefined });
  } catch (e) {
    const f = failureOf(e);
    if (f.retryable) {
      retryStreak = Math.min(retryStreak + 1, 5);
      retryAfter = Date.now() + Math.min(60_000, 2_000 * 2 ** retryStreak);
    }
    setStatus({ busy: false, lastError: f.retryable ? undefined : f.code });
  }
}

/** Sends queued events once their undo window has passed. */
function tick() {
  if (AppState.currentState && AppState.currentState !== 'active') return;
  const now = Date.now();
  if (now < retryAfter) return;
  const due = synced().some((h) => !h.sync!.frozen && !h.sync!.paused && h.events.some((e) => e.seq === undefined && now - e.at >= SEND_DELAY_MS));
  if (due) void requestSync();
}

// ---------- lifecycle ----------

function connect() {
  const accountId = currentSession()?.accountId ?? null;
  if (client && connectedAccountId !== accountId) disconnect();
  if (client) return;
  connectedAccountId = accountId;
  client = new ConvexClient(CONVEX_URL, { unsavedChangesWarning: false });
  client.setAuth(
    async ({ forceRefreshToken }) => {
      if (currentSession()?.accountId !== accountId) return null;
      const token = await accessToken(forceRefreshToken);
      return currentSession()?.accountId === accountId ? token : null;
    },
    (isAuthenticated) => setStatus({ connected: isAuthenticated }),
  );
  unsubscribePots = client.onUpdate(ref('pots:listMyPots'), {} as never, (pots: PotSummary[]) => {
    latestPots = pots;
    retryAfter = 0;
    retryStreak = 0;
    void requestSync();
  }, () => { /* auth or network: the next update or tick retries */ });
  timer = setInterval(tick, 2000);
  setStatus({ signedIn: true });
  registerPush(false).catch(() => {});
}

function disconnect() {
  unsubscribePots?.();
  unsubscribePots = null;
  if (timer) clearInterval(timer);
  timer = null;
  const c = client;
  client = null;
  connectedAccountId = null;
  latestPots = null;
  inviteChecks.clear();
  contractCheckedAt = 0;
  retryAfter = 0;
  retryStreak = 0;
  void c?.close();
  setStatus({ signedIn: false, connected: false, busy: false, ready: false });
}

let started = false;

/** Call once at launch. Follows the session: connects when signed in, disconnects when not. */
export function startSyncRuntime() {
  if (started) return;
  started = true;
  const follow = () => {
    const s = currentSession();
    // An expired or ended session hides that account's shared households at once.
    showAccount(s?.accountId ?? null);
    if (s) connect(); else disconnect();
  };
  subscribeSession(follow);
  void loadSession().then(follow).then(resumeAccountDeletion);
  AppState.addEventListener('change', (s) => {
    if (s === 'active') {
      retryAfter = 0;
      retryStreak = 0;
      void requestSync();
    }
  });
  if (Platform.OS === 'ios') {
    // Tapping a notification opens the household it is about.
    void import('expo-notifications').then((Notifications) => {
      Notifications.addNotificationResponseReceivedListener((response) => {
        const potId = (response.notification.request.content.data as { potId?: unknown } | undefined)?.potId;
        if (typeof potId === 'string' && getState().households.some((h) => h.id === potId)) switchHousehold(potId);
        void requestSync();
      });
    }).catch(() => {});
  }
}

// ---------- actions for screens ----------

/**
 * The Convex client waits for a connection instead of failing, which is right for background
 * sync but leaves a button spinning offline. Screens get an answer within `ms`; the request
 * itself still goes through once the connection is back.
 */
function within<T>(p: Promise<T>, ms = 15_000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject({ data: { code: 'TRANSPORT_UNAVAILABLE', retryable: true } }), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

export class NeedsSignIn extends Error { constructor() { super('NEEDS_SIGN_IN'); } }

/** Sign in (Apple or Google), then bring in this account's households. Returns how many arrived. */
export async function signIn(provider: 'apple' | 'google' = 'apple', webIdToken?: string): Promise<number> {
  if (provider === 'google') await signInWithGoogle(webIdToken); else await signInWithApple();
  connect();
  const before = getState().households.length;
  await requestSync();
  registerPush(true).catch(() => {});
  return getState().households.length - before;
}

/** Moves a household that lives only on this device to the server (you become its owner). */
export async function turnOnSync(householdId: ID): Promise<ID> {
  const accountId = currentSession()?.accountId;
  if (!accountId) throw new NeedsSignIn();
  const id = await persistSyncSetup(householdId, () => {
    if (currentSession()?.accountId !== accountId) throw new NeedsSignIn();
    return accountId;
  });
  if (currentSession()?.accountId !== accountId) throw new NeedsSignIn();
  connect();
  await within(promoteOnce(id));
  void requestSync();
  return id;
}

export async function lookUpInvite(code: string): Promise<InvitePreview> {
  return resolveInvite(SITE_URL, code);
}

function bindInviteClaim() {
  if (!currentSession()) throw new NeedsSignIn();
  connect();
  const accountId = currentSession()!.accountId;
  const joiningClient = client!;
  const assertAccount = () => {
    if (currentSession()?.accountId !== accountId || client !== joiningClient) {
      throw { data: { code: 'ACCOUNT_CHANGED', retryable: true } };
    }
  };
  // The background adapter follows the current session; a foreground claim must not.
  // Check both sides of every await so a late reply cannot populate the next account.
  const bound: Backend = {
    accountId,
    query: async (name, args) => { assertAccount(); const result = await joiningClient.query(ref(name), args as never); assertAccount(); return result as never; },
    mutation: async (name, args) => { assertAccount(); const result = await joiningClient.mutation(ref(name), args as never); assertAccount(); return result as never; },
  };
  return {
    assertAccount,
    claim: async (preview: Extract<InvitePreview, { status: 'active' }>) => {
      assertAccount();
      const result = await within(claimInvite(bound, access, preview), 30_000);
      assertAccount();
      if (result.status === 'joined') switchHousehold(result.householdId);
      return result;
    },
  };
}

export async function joinWithInvite(preview: Extract<InvitePreview, { status: 'active' }>) {
  return bindInviteClaim().claim(preview);
}

/** A refreshed preview belongs to the same account and client as the original Join action. */
export async function joinWithInviteRecheck(
  preview: Extract<InvitePreview, { status: 'active' }>,
  recheck: () => Promise<InvitePreview>,
  onPreview?: (preview: InvitePreview) => void,
) {
  const { claim, assertAccount } = bindInviteClaim();
  try {
    return await claimInviteWithRecheck(preview, claim, async () => {
      assertAccount();
      const fresh = await recheck();
      assertAccount();
      return fresh;
    }, onPreview);
  } finally {
    assertAccount();
  }
}

// ---------- card sync (convex/cardSync.ts) ----------

export type CardSyncCard = { last4: string; forUnitId: ID; label: string };
export type CardSyncStatus = { cards: CardSyncCard[]; actorMemberId: ID; createdAt: number; lastUsedAt: number | null; added: bigint } | null;

/** A new random sync key. Only its SHA-256 goes to the server; the key itself is shown once. */
async function newCardSyncKey(): Promise<{ key: string; hash: string }> {
  const Crypto = await import('expo-crypto');
  const key = `nscs_${base64url(Crypto.getRandomBytes(32))}`;
  const hash = await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, key, { encoding: Crypto.CryptoEncoding.HEX });
  return { key, hash: hash.toLowerCase() };
}

export const cardSync = {
  status: (h: Household) => within(backend.query<CardSyncStatus>('cardSync:status', { potId: h.id })),
  /** Links the cards and returns the key for the sync script. Replaces any earlier key. */
  link: async (h: Household, cards: CardSyncCard[]): Promise<string> => {
    const { key, hash } = await newCardSyncKey();
    let timeZone = 'UTC';
    try { timeZone = (await import('./timezones')).wireTimeZone(); } catch { /* UTC */ }
    await within(backend.mutation('cardSync:link', { potId: h.id, keyHash: hash, timeZone, cards }));
    return key;
  },
  unlink: (h: Household) => within(backend.mutation('cardSync:unlink', { potId: h.id })),
};

/** Where the sync script sends spends. */
export const CARD_SYNC_URL = `${SITE_URL}/card-sync/spends`;

// ---------- AI agent access (convex/agentAccess.ts, convex/agentOAuth.ts) ----------

export type AgentConnection = {
  id: string; name: string; kind: 'oauth' | 'link'; hint: string | null; potId: string | null;
  /** Older servers don't send it; the agent can then only read. */
  permissions?: AgentPermissions;
  createdAt: number; lastUsedAt: number | null;
};
export type AgentActivity = { id: string; agent: string; tool: string; ok: boolean; at: number };
export type AgentRequest =
  | { status: 'expired' }
  | { status: 'pending'; agent: string; verifiedHost: string | null; returnsTo: string; returnsToThisComputer: boolean };

/**
 * The MCP address. Claude and ChatGPT take it bare and then ask the person to approve; a secret
 * link adds the secret after a slash. The web host passes /mcp/* through to the backend.
 */
export const AGENT_MCP_URL = `${PUBLIC_SITE_URL}/mcp`;

let anonymous: import('convex/browser').ConvexHttpClient | null = null;
/** The consent page is read before sign-in, so it uses a client without an account. */
async function anonymousClient() {
  if (!anonymous) {
    const { ConvexHttpClient } = await import('convex/browser');
    anonymous = new ConvexHttpClient(CONVEX_URL);
  }
  return anonymous;
}

export const agents = {
  list: () => within(backend.query<AgentConnection[]>('agentAccess:listMine', {})),
  activity: () => within(backend.query<AgentActivity[]>('agentAccess:recentActivity', {})),
  /** Connects an agent with a secret link. The secret is made here and handed over once; only its SHA-256 reaches the server. */
  connect: async (name: string, potId: string | null): Promise<{ link: string }> => {
    const Crypto = await import('expo-crypto');
    const secret = `nsag_${base64url(Crypto.getRandomBytes(32))}`;
    const keyHash = (await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, secret, { encoding: Crypto.CryptoEncoding.HEX })).toLowerCase();
    await within(backend.mutation('agentAccess:connect', { name, keyHash, keyHint: secret.slice(0, 9), permissions: ALL_ON, ...(potId ? { potId } : {}) }));
    return { link: `${AGENT_MCP_URL}/${secret}` };
  },
  disconnect: (id: string) => within(backend.mutation('agentAccess:disconnect', { id })),
  /** Turns one write switch on or off. The agent's next call follows it. */
  setPermission: (id: string, permission: AgentPermission, allowed: boolean) =>
    within(backend.mutation<{ permissions: AgentPermissions }>('agentAccess:setPermission', { id, permission, allowed })),
  /** The "Connect to Numa Shared" page (app/src/app/connect.tsx). */
  consent: {
    describe: async (request: string) => within((await anonymousClient()).query(ref('agentOAuth:describeRequest'), { request } as never) as Promise<AgentRequest>),
    households: () => within(backend.query<Array<{ id: string; name: string | null }>>('agentOAuth:myHouseholds', {})),
    /** Approves for all of the person's households. The server still takes one household for older clients. */
    approve: (request: string) => {
      if (!client) return Promise.reject({ data: { code: 'AUTH_REQUIRED', retryable: false } });
      return within(client.action(ref('agentOAuth:approve'), { request } as never) as Promise<{ redirectTo: string }>);
    },
    deny: async (request: string) => within((await anonymousClient()).mutation(ref('agentOAuth:deny'), { request } as never) as Promise<{ redirectTo: string | null }>),
  },
};

/** A read-only key Numa Pro uses to copy household balances. It cannot change a household. */
export const proLink = {
  status: () => within(backend.query<{ hint: string; createdAt: number; lastUsedAt: number | null } | null>('proBalances:status', {})),
  revoke: () => within(backend.mutation('proBalances:revoke', {})),
  /** The secret is made here and handed over once; only its SHA-256 reaches the server. */
  issue: async (): Promise<{ key: string }> => {
    const Crypto = await import('expo-crypto');
    const secret = `nspro_${base64url(Crypto.getRandomBytes(32))}`;
    const keyHash = (await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, secret, { encoding: Crypto.CryptoEncoding.HEX })).toLowerCase();
    await within(backend.mutation('proBalances:issue', { keyHash, keyHint: secret.slice(0, 12) }));
    return { key: secret };
  },
};

/** Online-only household changes. Each throws when offline so the screen can say so. */
export const online = {
  addPerson: (h: Household, name: string) => within(addPersonOnline(backend, access, h.id, name)).then((id) => { issueInvites(backend, access, h.id).catch(() => {}); return id; }),
  rename: (h: Household, name: string) => within(renameOnline(backend, access, h.id, name)),
  regroup: (h: Household, arrangement: ID[][]) => within(regroupOnline(backend, access, h.id, arrangement)),
  leave: async (h: Household) => { await within(leaveOnline(backend, access, h.id)); removeHousehold(h.id); },
  removePerson: (h: Household, personId: ID) => within(removePersonOnline(backend, access, h.id, personId)),
  deleteHousehold: (h: Household) => within(deleteHouseholdOnline(backend, access, h.id), 30_000),
  invites: (h: Household) => within(issueInvites(backend, access, h.id)),
  invite: (h: Household, memberId: ID) => within((async () => {
    await issueInvites(backend, access, h.id);
    const invite = access.get(h.id)?.sync?.invites?.[memberId];
    return inviteUsable(invite) ? invite! : null;
  })()),
  replaceInvite: (h: Household, memberId: ID, inviteId: ID) => within(issueInvites(backend, access, h.id, Date.now(), { memberId, inviteId })),
  retry: (h: Household) => { retryAfter = 0; retryStreak = 0; resume(access, h.id); return requestSync(); },
};

/** Signs out: ends the session and removes households that live on the server from this device. */
export async function signOutEverywhere(): Promise<void> {
  // Give queued changes one last chance to reach the server.
  try { await within(requestSync(), 8_000); } catch { /* the sheet warned about unsent changes */ }
  try { await unregisterPush(); } catch { /* best effort */ }
  const accountId = currentSession()?.accountId;
  await signOutSession();
  disconnect();
  if (accountId) forgetAccount(accountId);
  for (const h of synced()) removeHousehold(h.id);
  await flushPersistence();
}

// ---------- account deletion ----------

const deletion: DeletionDeps = {
  post,
  read: readDeletion,
  write: writeDeletion,
  session: () => currentSession(),
  purgeLocal: async (accountId) => {
    forgetAccount(accountId);
    await flushPersistence();
    if (currentSession()?.accountId === accountId) {
      disconnect();
      await forgetSession();
    }
  },
};

/** What deleting the account would do to each household. */
export function accountDeletionPreview(): Promise<DeletionPreview> {
  return within(previewDeletion(deletion), 20_000);
}

/** Deletes the account on the server, then its households and session on this phone. */
export async function deleteAccount(): Promise<void> {
  try { await unregisterPush(); } catch { /* the server removes push tokens too */ }
  await runDeletion(deletion);
}

/** A deletion interrupted by a crash or lost connection finishes on the next launch. */
async function resumeAccountDeletion() {
  if (await readDeletion()) await runDeletion(deletion).catch(() => { /* tried again next launch */ });
}

/** Changes in shared households that haven't reached the server yet. */
export const unsentCount = () => synced().reduce((n, h) => n + h.events.filter((e) => e.seq === undefined).length, 0);

// ---------- push ----------

let pushToken: string | null = null;

/**
 * Registers this iPhone for notifications. With `ask: false` it only refreshes an existing
 * permission (used at launch); with `ask: true` it may show the system prompt.
 */
export async function registerPush(ask = true): Promise<boolean> {
  if (Platform.OS !== 'ios' || !client || !getState().prefs.notifications) return false;
  const Notifications = await import('expo-notifications');
  const perm = ask
    ? await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } })
    : await Notifications.getPermissionsAsync();
  if (!perm.granted) return false;
  const token = await Notifications.getDevicePushTokenAsync();
  const hex = String(token.data).toLowerCase();
  if (!/^[0-9a-f]{64,200}$/.test(hex)) return false;
  let timeZone = 'UTC';
  try { timeZone = (await import('./timezones')).wireTimeZone(); } catch { /* UTC */ }
  await backend.mutation('notifications:registerPushToken', { deviceToken: hex, environment: __DEV__ ? 'sandbox' : 'production', timeZone });
  pushToken = hex;
  return true;
}

export async function unregisterPush() {
  if (!pushToken || !client) return;
  await backend.mutation('notifications:unregisterPushToken', { deviceToken: pushToken });
  pushToken = null;
}
