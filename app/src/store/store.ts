// Local-first household store. Every change is an appended ledger event, validated by the core
// before it is accepted. All durable storage writes run as lock-serialized Read-Modify-Write
// operations against the latest persisted snapshot so concurrent tabs never overwrite each other.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';
import {
  canUndoInHousehold, reduce, sampleHousehold,
} from '@/core';
import type {
  ExpenseContent, Household, ID, LedgerEvent, OpeningContent, OpeningEntry, Person, Group,
  SettlementContent,
} from '@/core/types';
import { GROUP_COLORS, MAX_GROUPS } from '@/core/types';
import { maxGroupSize } from '../sync/contract';
import { newId, inviteCode, todayISO } from './ids';
import { withStorageLock } from './storageLock';
import { showToast } from './ui';
import { isPersonReferenced, stamp } from '../sync/mapping';
import { isSending } from '../sync/engine';

export type Appearance = 'system' | 'light' | 'dark';

export type Prefs = { hideAmounts: boolean; appearance: Appearance; notifications: boolean };

export type State = {
  version: 1;
  households: Household[];
  activeId: ID | null;
  prefs: Prefs;
  /** Households locked on sign-out ("Lock and sign out") stay on the device but hidden. */
  locked: boolean;
  /** Event ids created on this device in this session, newest last: the Undo lane reads these. */
  recent: { eventId: ID; householdId: ID; at: number; label: string }[];
  /**
   * Shared households of accounts that aren't signed in right now, by account id ('?' for copies
   * made before households recorded their account). They stay on the device, out of sight, until
   * that account signs in again.
   */
  parked?: Record<string, Household[]>;
};

type PersistedState = Omit<State, 'recent'> & {
  /** Tombstones for recently undone local event ids so stale sync snapshots can never resurrect them. */
  undone?: Record<ID, number>;
};

type DiskRead =
  | { status: 'absent'; state: PersistedState }
  | { status: 'ok'; state: PersistedState }
  | { status: 'unreadable'; reason: 'io' | 'corrupt'; error?: unknown };

type OpResult = { next: PersistedState; changed: boolean };
type OpOptions = { setsActive?: boolean; retainOnFailure?: boolean; alwaysEnqueue?: boolean };
type SyncOp = {
  readonly id: number;
  readonly setsActive?: boolean;
  readonly retainOnFailure?: boolean;
  readonly alwaysEnqueue?: boolean;
  apply(base: PersistedState): OpResult;
};

const STORAGE_KEY = 'numa-shared/state/v1';
const STORAGE_FAILURE_MESSAGE = 'Couldn’t save on this phone. Free up some space, then try again.';
const UNDONE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_UNDONE_TOMBSTONES = 200;

const initialPersisted: PersistedState = {
  version: 1,
  households: [],
  activeId: null,
  prefs: { hideAmounts: false, appearance: 'system', notifications: true },
  locked: false,
};

const initial: State = {
  ...initialPersisted,
  recent: [],
};

let committed: PersistedState = initialPersisted;
let state: State = initial;
let hydrated = false;
const listeners = new Set<() => void>();

let pendingOps: SyncOp[] = [];
let opSeq = 1;
let drainTimer: ReturnType<typeof setTimeout> | null = null;

function notify() {
  for (const l of listeners) l();
}

function toPersisted(s: State): PersistedState {
  const { recent: _recent, ...rest } = s;
  return committed.undone ? { ...rest, undone: committed.undone } : rest;
}

function serialize(p: PersistedState): string {
  return JSON.stringify(p);
}

function parseUndone(raw: unknown): Record<ID, number> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const out: Record<ID, number> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'number' && Number.isFinite(v)) {
      out[k] = v;
      count += 1;
    }
  }
  return count > 0 ? out : undefined;
}

function recordUndone(existing: Record<ID, number> | undefined, eventId: ID, now: number): Record<ID, number> {
  const entries = Object.entries(existing ?? {})
    .filter(([id, at]) => id !== eventId && now - at < UNDONE_TTL_MS)
    .sort((a, b) => a[1] - b[1]);
  entries.push([eventId, now]);
  const kept = entries.length > MAX_UNDONE_TOMBSTONES ? entries.slice(-MAX_UNDONE_TOMBSTONES) : entries;
  return Object.fromEntries(kept);
}

function parsePersisted(raw: string): PersistedState | null {
  try {
    const saved = JSON.parse(raw) as Partial<PersistedState> | null;
    if (!saved || typeof saved !== 'object' || saved.version !== 1 || !Array.isArray(saved.households)) return null;
    const undone = parseUndone(saved.undone);
    return {
      version: 1,
      households: saved.households,
      activeId: saved.activeId ?? null,
      prefs: { ...initialPersisted.prefs, ...(saved.prefs ?? {}) },
      locked: !!saved.locked,
      ...(saved.parked ? { parked: saved.parked } : {}),
      ...(undone ? { undone } : {}),
    };
  } catch {
    return null;
  }
}

async function readDisk(): Promise<DiskRead> {
  let raw: string | null;
  try {
    raw = await AsyncStorage.getItem(STORAGE_KEY);
  } catch (error) {
    return { status: 'unreadable', reason: 'io', error };
  }
  if (raw === null || raw === undefined) {
    return { status: 'absent', state: initialPersisted };
  }
  const parsed = parsePersisted(raw);
  if (!parsed) {
    return { status: 'unreadable', reason: 'corrupt' };
  }
  return { status: 'ok', state: parsed };
}

function makeOp(apply: (base: PersistedState) => OpResult, opts: OpOptions = {}): SyncOp {
  return { id: opSeq++, ...opts, apply };
}

function dropOps(batch: readonly SyncOp[]) {
  if (!batch.length) return;
  const ids = new Set(batch.map((o) => o.id));
  pendingOps = pendingOps.filter((o) => !ids.has(o.id));
}

function dropFailedBatch(batch: readonly SyncOp[]) {
  if (!batch.length) return;
  const dropIds = new Set(batch.filter((o) => !o.retainOnFailure).map((o) => o.id));
  if (dropIds.size > 0) pendingOps = pendingOps.filter((o) => !dropIds.has(o.id));
}

function clearDrainTimer() {
  if (drainTimer !== null) {
    clearTimeout(drainTimer);
    drainTimer = null;
  }
}

function applyOps(base: PersistedState, ops: readonly SyncOp[]): { next: PersistedState; changed: boolean; setsActive: boolean } {
  let cur = base;
  let changed = false;
  let setsActive = false;
  for (const op of ops) {
    try {
      const res = op.apply(cur);
      if (res.changed) {
        cur = res.next;
        changed = true;
        if (op.setsActive) setsActive = true;
      }
    } catch {
      // A queued structural op (e.g. setGroups) became invalid on fresh disk state; skip cleanly.
    }
  }
  return { next: cur, changed, setsActive };
}

function projectState(
  base: PersistedState,
  ops: readonly SyncOp[],
  currentActiveId: ID | null,
  currentRecent: State['recent'],
  preserveActive: boolean,
): State {
  const applied = applyOps(base, ops);
  const visible = partitionByAccount(applied.next, account).next;
  const keepLocalActive = preserveActive && !applied.setsActive && currentActiveId !== null
    && visible.households.some((h) => h.id === currentActiveId);
  const activeId = keepLocalActive
    ? currentActiveId
    : applied.setsActive
      ? visible.activeId
      : visible.activeId !== null && visible.households.some((h) => h.id === visible.activeId)
        ? visible.activeId
        : (visible.households[0]?.id ?? null);
  const validIds = new Set(visible.households.map((h) => h.id));
  const recent = currentRecent.filter((r) => validIds.has(r.householdId));
  const { undone: _undone, ...visibleState } = visible;
  return { ...visibleState, activeId, recent };
}

function scheduleDrain() {
  if (!hydrated || drainTimer !== null || pendingOps.length === 0) return;
  drainTimer = setTimeout(() => {
    drainTimer = null;
    void drainPending(false);
  }, 0);
}

/**
 * Drains queued synchronous-API mutations as one serialized Read-Modify-Write inside the storage lock.
 * Fails closed without overwriting unreadable/corrupt storage, rolls back failed ordinary writes,
 * and retains durable cleanup ops (e.g. account purge during sign-out) across failed writes for retry.
 */
async function drainPending(rethrow: boolean): Promise<void> {
  clearDrainTimer();
  let shouldNotify = false;
  let shouldReschedule = false;
  let writeError: unknown = null;
  await withStorageLock(async () => {
    const batch = pendingOps.slice();
    if (!batch.length) return;
    const disk = await readDisk();
    if (disk.status === 'unreadable') {
      dropFailedBatch(batch);
      state = projectState(committed, pendingOps, state.activeId, state.recent, true);
      shouldNotify = true;
      writeError = new SaveError(STORAGE_FAILURE_MESSAGE);
      return;
    }
    const freshDisk = disk.state;
    const applied = applyOps(freshDisk, batch);
    if (!applied.changed) {
      dropOps(batch);
      committed = freshDisk;
      state = projectState(committed, pendingOps, state.activeId, state.recent, !applied.setsActive);
      shouldNotify = true;
      shouldReschedule = pendingOps.length > 0;
      return;
    }
    try {
      await AsyncStorage.setItem(STORAGE_KEY, serialize(applied.next));
    } catch (err) {
      // Roll back non-retained writes so unpersisted edits never leak; retain cleanup ops for retry.
      dropFailedBatch(batch);
      committed = freshDisk;
      state = projectState(committed, pendingOps, state.activeId, state.recent, true);
      shouldNotify = true;
      writeError = err;
      return;
    }
    dropOps(batch);
    committed = applied.next;
    state = projectState(committed, pendingOps, state.activeId, state.recent, !applied.setsActive);
    shouldNotify = true;
    shouldReschedule = pendingOps.length > 0;
  });
  if (shouldNotify) notify();
  if (shouldReschedule) scheduleDrain();
  if (writeError) {
    if (rethrow) throw writeError;
    showToast(STORAGE_FAILURE_MESSAGE);
  }
}

/** Flushes all queued writes inside the storage lock; resolves once durable on disk. */
export function flushPersistence(): Promise<void> {
  return drainPending(true);
}

function enqueueOp(op: SyncOp): boolean {
  const res = op.apply(toPersisted(state));
  if (!res.changed && !op.alwaysEnqueue) return false;
  if (!hydrated) {
    if (res.changed) {
      committed = res.next;
      state = projectState(committed, [], state.activeId, state.recent, !op.setsActive);
      notify();
    }
    return res.changed;
  }
  pendingOps.push(op);
  state = projectState(committed, pendingOps, state.activeId, state.recent, !op.setsActive);
  notify();
  scheduleDrain();
  return true;
}

export async function hydrate(): Promise<void> {
  clearDrainTimer();
  pendingOps = [];
  await withStorageLock(async () => {
    const disk = await readDisk();
    if (disk.status === 'unreadable') {
      // Never block app launch or overwrite unreadable/corrupt storage.
      committed = initialPersisted;
      state = projectState(initialPersisted, [], null, [], false);
      hydrated = true;
      return;
    }
    const freshDisk = disk.state;
    const partitioned = partitionByAccount(freshDisk, account);
    let nextCommitted = partitioned.next;
    if (partitioned.changed) {
      try {
        await AsyncStorage.setItem(STORAGE_KEY, serialize(partitioned.next));
      } catch {
        // Storage failure during hydration must never block launching the app.
        nextCommitted = freshDisk;
      }
    }
    committed = nextCommitted;
    state = projectState(partitioned.next, [], null, [], false);
    hydrated = true;
  });
  notify();
}

/** Reads the latest persisted snapshot inside the storage lock without writing. */
export async function refreshFromStorage(): Promise<void> {
  if (!hydrated) return;
  let shouldNotify = false;
  await withStorageLock(async () => {
    const disk = await readDisk();
    if (disk.status === 'unreadable') return;
    const freshDisk = disk.state;
    const nextState = projectState(freshDisk, pendingOps, state.activeId, state.recent, true);
    const same = serialize(freshDisk) === serialize(committed)
      && JSON.stringify(nextState) === JSON.stringify(state);
    committed = freshDisk;
    state = nextState;
    shouldNotify = !same;
  });
  if (shouldNotify) notify();
}

// On the web, two tabs share one saved state. When another tab writes, re-read the latest
// snapshot inside the storage lock so stale storage events can never overwrite newer writes.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && typeof document !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if ((e.key !== STORAGE_KEY && e.key !== null) || !hydrated) return;
    void refreshFromStorage();
  });
}

// ---------- which account's households are shown ----------

const UNKNOWN_ACCOUNT = '?';
/** The signed-in account the runtime last reported; undefined until it has. */
let account: string | null | undefined;

const ownerOf = (h: Household) => h.sync?.accountId ?? UNKNOWN_ACCOUNT;

function partitionByAccount(base: PersistedState, acct: string | null | undefined): OpResult {
  if (acct === undefined) return { next: base, changed: false };
  const parked: Record<string, Household[]> = {};
  for (const [k, list] of Object.entries(base.parked ?? {})) parked[k] = [...list];
  const visible: Household[] = [];
  const pool = [...base.households, ...(acct ? parked[acct] ?? [] : [])];
  if (acct) delete parked[acct];
  const seenKeys = new Set<string>();
  for (const h of pool) {
    if (!h.sync) {
      const key = `local:${h.id}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      visible.push(h);
      continue;
    }
    // A copy from before households recorded their account, shown under the session that was
    // already signed in, is that account's.
    const owner: string = ownerOf(h) === UNKNOWN_ACCOUNT && acct && base.households.includes(h) ? acct : ownerOf(h);
    // Deduplicate per (owner, householdId) so two accounts sharing the same household id never clobber each other.
    const key = `shared:${owner}:${h.id}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const kept = owner === h.sync.accountId ? h : { ...h, sync: { ...h.sync, accountId: owner === UNKNOWN_ACCOUNT ? undefined : owner } };
    if (owner === acct) {
      visible.push(kept);
    } else {
      const list = (parked[owner] ?? []).filter((x) => x.id !== kept.id);
      list.push(kept);
      parked[owner] = list;
    }
  }
  const prevParked = base.parked ?? {};
  const parkedKeys = Object.keys(parked);
  const unchanged = visible.length === base.households.length
    && visible.every((h, i) => h === base.households[i])
    && parkedKeys.length === Object.keys(prevParked).length
    && parkedKeys.every((k) => {
      const a = parked[k];
      const b = prevParked[k];
      return !!b && a.length === b.length && a.every((x, i) => x === b[i]);
    });
  if (unchanged) return { next: base, changed: false };
  const activeId = visible.some((h) => h.id === base.activeId) ? base.activeId : (visible[0]?.id ?? null);
  return { next: { ...base, households: visible, parked, activeId }, changed: true };
}

/**
 * Shows the shared households of `accountId` (null: signed out or the session expired) and parks
 * every other account's, so one person's households never show under another's sign-in.
 * Households that live only on this device are always shown.
 */
export function showAccount(accountId: string | null) {
  account = accountId;
  if (!hydrated) return;
  enqueueOp(makeOp((base) => partitionByAccount(base, accountId)));
}

/** Sign-out: removes an account's shared households from this device, shown or parked. */
export function forgetAccount(accountId: string) {
  enqueueOp(makeOp((base) => {
    const parked = { ...base.parked };
    const hadParked = accountId in parked;
    delete parked[accountId];
    const rest = base.households.filter((h) => !h.sync || (h.sync.accountId ?? accountId) !== accountId);
    if (!hadParked && rest.length === base.households.length) return { next: base, changed: false };
    const activeId = rest.some((h) => h.id === base.activeId) ? base.activeId : (rest[0]?.id ?? null);
    return { next: { ...base, parked, households: rest, activeId }, changed: true };
  }, { retainOnFailure: true, alwaysEnqueue: true }));
}

/** For the sync runtime: legacy copies the server confirms as this account's come back into view. */
export function claimParked(accountId: string, potIds: ID[]) {
  if (account !== accountId || !potIds.length) return;
  const ids = new Set(potIds);
  enqueueOp(makeOp((base) => {
    if (account !== accountId) return { next: base, changed: false };
    const unknown = base.parked?.[UNKNOWN_ACCOUNT] ?? [];
    const mine = unknown.filter((h) => ids.has(h.id));
    if (!mine.length) return { next: base, changed: false };
    const parked = { ...base.parked, [UNKNOWN_ACCOUNT]: unknown.filter((h) => !ids.has(h.id)) };
    const claimed = mine.map((h) => ({ ...h, sync: { ...h.sync!, accountId } }));
    return {
      next: {
        ...base,
        parked,
        households: [...base.households, ...claimed],
        activeId: base.activeId ?? claimed[0].id,
      },
      changed: true,
    };
  }));
}

export function getState() { return state; }

export function subscribe(l: () => void) {
  listeners.add(l);
  return () => { listeners.delete(l); };
}

export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(subscribe, () => selector(state), () => selector(state));
}

// ---------- selectors ----------

export const activeHousehold = (s: State): Household | null =>
  s.locked ? null : s.households.find((h) => h.id === s.activeId) ?? null;

const ledgerCache = new WeakMap<Household, ReturnType<typeof reduce>>();
export function ledgerOf(h: Household) {
  let l = ledgerCache.get(h);
  if (!l) { l = reduce(h); ledgerCache.set(h, l); }
  return l;
}

export const you = (h: Household): Person => h.people.find((p) => p.id === h.youId)!;
export const yourGroup = (h: Household): Group => h.groups.find((g) => g.id === you(h).groupId)!;
export const personById = (h: Household, id: ID) => h.people.find((p) => p.id === id);
export const groupById = (h: Household, id: ID) => h.groups.find((g) => g.id === id);
export const groupOfPerson = (h: Household, personId: ID) => groupById(h, personById(h, personId)!.groupId)!;

// ---------- household lifecycle ----------

function replaceHousehold(base: PersistedState, id: ID, nextH: Household): PersistedState {
  return { ...base, households: base.households.map((h) => (h.id === id ? nextH : h)) };
}

function mergeSeen(existing: Household['seen'], incoming: Household['seen'], events: readonly LedgerEvent[]): Household['seen'] {
  const valid = new Set(events.map((e) => e.id));
  const merged: Household['seen'] = {};
  for (const [eid, by] of Object.entries(existing)) {
    if (valid.has(eid)) merged[eid] = { ...by };
  }
  for (const [eid, by] of Object.entries(incoming)) {
    merged[eid] = { ...(merged[eid] ?? {}), ...by };
  }
  return merged;
}

function mergePutHousehold(
  existing: Household | undefined,
  incoming: Household,
  undone: Readonly<Record<ID, number>> | undefined,
): Household {
  const isUndone = (e: LedgerEvent) => e.seq === undefined && !!undone?.[e.id];
  if (!existing) {
    const events = incoming.events.filter((e) => !isUndone(e));
    return events.length === incoming.events.length ? incoming : { ...incoming, events };
  }
  const bothSynced = !!existing.sync && !!incoming.sync;
  const rejectedIds = new Set((incoming.sync?.rejected ?? []).map((r) => r.eventId));

  let events: LedgerEvent[];
  if (bothSynced) {
    const confirmedById = new Map<ID, LedgerEvent>();
    for (const e of existing.events) {
      if (e.seq !== undefined) confirmedById.set(e.id, e);
    }
    for (const e of incoming.events) {
      if (e.seq === undefined) continue;
      const prev = confirmedById.get(e.id);
      if (!prev || incoming.sync!.lastTextRev >= existing.sync!.lastTextRev) {
        confirmedById.set(e.id, e);
      }
    }
    const confirmed = [...confirmedById.values()].sort((a, b) => a.seq! - b.seq!);
    const incomingUnsentById = new Map<ID, LedgerEvent>();
    for (const e of incoming.events) {
      if (e.seq === undefined && !isUndone(e)) incomingUnsentById.set(e.id, e);
    }
    // Preserve fresh disk unsent events (unless now confirmed, rejected, or undone), and never
    // resurrect unsent events that were undone/removed from fresh disk.
    const unsent: LedgerEvent[] = [];
    for (const e of existing.events) {
      if (e.seq !== undefined) continue;
      if (confirmedById.has(e.id) || rejectedIds.has(e.id) || isUndone(e)) continue;
      unsent.push(incomingUnsentById.get(e.id) ?? e);
    }
    events = [...confirmed, ...unsent];
  } else {
    const incomingIds = new Set(incoming.events.map((e) => e.id));
    const filteredIncoming = incoming.events.filter((e) => !isUndone(e));
    const extraLocal = incoming.sync && !existing.sync
      ? existing.events.filter((e) => e.seq === undefined && !incomingIds.has(e.id) && !rejectedIds.has(e.id) && !isUndone(e))
      : [];
    events = [...filteredIncoming, ...extraLocal];
  }

  let sync = incoming.sync;
  if (sync && existing.sync) {
    // Archived/frozen protection is monotonic: a stale sync snapshot must never clear frozen.
    const frozen = existing.sync.frozen === true ? true : sync.frozen;
    const lastSeq = Math.max(existing.sync.lastSeq, sync.lastSeq);
    const lastTextRev = Math.max(existing.sync.lastTextRev, sync.lastTextRev);
    sync = {
      ...sync,
      lastSeq,
      lastTextRev,
      ...(frozen !== undefined ? { frozen } : {}),
      ...(sync.accountId === undefined && existing.sync.accountId !== undefined ? { accountId: existing.sync.accountId } : {}),
    };
  } else if (!sync && existing.sync?.frozen) {
    sync = existing.sync;
  }

  const staleServerSnapshot = bothSynced && incoming.sync!.lastSeq < existing.sync!.lastSeq;
  return {
    ...incoming,
    ...(staleServerSnapshot ? { name: existing.name, people: existing.people, groups: existing.groups } : {}),
    events,
    seen: mergeSeen(existing.seen, incoming.seen, events),
    ...(sync !== undefined ? { sync } : {}),
  };
}

export type NewHouseholdInput = { name: string; currency: string; youName: string; others: string[] };

export function createHousehold(input: NewHouseholdInput): ID {
  const now = Date.now();
  const people: Person[] = [];
  const groups: Group[] = [];
  const add = (name: string, joined: boolean) => {
    const gid = newId('g');
    const pid = newId('p');
    groups.push({ id: gid, color: GROUP_COLORS[groups.length % GROUP_COLORS.length], memberIds: [pid] });
    // A one-person group's id is that person's settlement unit.
    people.push({ id: pid, name: name.trim(), groupId: gid, joined, joinedAt: joined ? now : undefined, unitId: gid });
    return pid;
  };
  const youId = add(input.youName || 'You', true);
  for (const n of input.others.filter((x) => x.trim()).slice(0, MAX_GROUPS - 1)) add(n, false);
  const h: Household = {
    id: newId('h'), name: input.name.trim() || 'Our place', currency: input.currency, createdAt: now,
    people, groups, youId, events: [], seen: {}, inviteCode: inviteCode(),
  };
  enqueueOp(makeOp((base) => ({
    next: { ...base, households: [...base.households.filter((x) => x.id !== h.id), h], activeId: h.id, locked: false },
    changed: true,
  }), { setsActive: true }));
  return h.id;
}

export function loadSample(): ID {
  const h = sampleHousehold(Date.now());
  enqueueOp(makeOp((base) => ({
    next: { ...base, households: [...base.households.filter((x) => x.id !== h.id), h], activeId: h.id, locked: false },
    changed: true,
  }), { setsActive: true }));
  return h.id;
}

export function switchHousehold(id: ID) {
  enqueueOp(makeOp((base) => {
    if (base.activeId === id && !base.locked) return { next: base, changed: false };
    return { next: { ...base, activeId: id, locked: false }, changed: true };
  }, { setsActive: true }));
}

export function renameHousehold(id: ID, name: string) {
  enqueueOp(makeOp((base) => {
    const h = base.households.find((x) => x.id === id);
    if (!h || h.sync?.frozen || h.name === name) return { next: base, changed: false };
    return { next: replaceHousehold(base, id, { ...h, name }), changed: true };
  }));
}

/** For the sync runtime: replace (or add) a household as the server shaped it. */
export function putHousehold(h: Household) {
  const capturedAccount = account;
  enqueueOp(makeOp((base) => {
    // A sync that finishes after its account signed out must not bring the household back into view.
    if (h.sync?.accountId && capturedAccount !== undefined && h.sync.accountId !== capturedAccount) {
      const parkedList = base.parked?.[h.sync.accountId] ?? [];
      const existingParked = parkedList.find((x) => x.id === h.id);
      const mergedParked = mergePutHousehold(existingParked, h, base.undone);
      const list = parkedList.filter((x) => x.id !== h.id);
      return {
        next: { ...base, parked: { ...base.parked, [h.sync.accountId]: [...list, mergedParked] } },
        changed: true,
      };
    }
    const owner = h.sync ? ownerOf(h) : null;
    const inHouseholds = base.households.find((x) => x.id === h.id);
    const sameOwnerInHouseholds = !!inHouseholds && (!inHouseholds.sync || !h.sync || ownerOf(inHouseholds) === owner);
    const parkedForOwner = owner ? (base.parked?.[owner] ?? []) : [];
    const existing = sameOwnerInHouseholds
      ? inHouseholds
      : owner
        ? parkedForOwner.find((x) => x.id === h.id)
        : undefined;
    const merged = mergePutHousehold(existing, h, base.undone);
    let nextParked = base.parked ? { ...base.parked } : undefined;
    if (owner && !sameOwnerInHouseholds && existing && nextParked?.[owner]) {
      const remaining = nextParked[owner].filter((x) => x.id !== h.id);
      if (remaining.length) nextParked[owner] = remaining;
      else delete nextParked[owner];
    }
    if (inHouseholds && !sameOwnerInHouseholds && inHouseholds.sync) {
      const otherOwner = ownerOf(inHouseholds);
      nextParked ??= {};
      const parkedOther = (nextParked[otherOwner] ?? []).filter((x) => x.id !== inHouseholds.id);
      nextParked[otherOwner] = [...parkedOther, inHouseholds];
    }
    return {
      next: {
        ...base,
        ...(nextParked ? { parked: nextParked } : {}),
        households: inHouseholds
          ? base.households.map((x) => (x.id === h.id ? merged : x))
          : [...base.households, merged],
        activeId: base.activeId ?? h.id,
      },
      changed: true,
    };
  }));
}

export function removeHousehold(id: ID) {
  const target = state.households.find((h) => h.id === id);
  const retainOnFailure = !!target?.sync;
  enqueueOp(makeOp((base) => {
    if (!base.households.some((h) => h.id === id)) return { next: base, changed: false };
    const rest = base.households.filter((h) => h.id !== id);
    return {
      next: {
        ...base,
        households: rest,
        activeId: base.activeId === id ? (rest[0]?.id ?? null) : base.activeId,
      },
      changed: true,
    };
  }, { setsActive: true, retainOnFailure }));
}

/**
 * The currency is fixed once the first financial record exists, and once the household is shared
 * (the server fixed it when the household moved there).
 */
export const currencyLocked = (h: Household) => h.events.length > 0 || !!h.sync;

export function setCurrency(id: ID, currency: string) {
  enqueueOp(makeOp((base) => {
    const h = base.households.find((x) => x.id === id);
    if (!h || h.sync?.frozen || currencyLocked(h) || h.currency === currency) return { next: base, changed: false };
    return { next: replaceHousehold(base, id, { ...h, currency }), changed: true };
  }));
}

export function hasFinancialHistory(h: Household) { return h.events.length > 0; }

/** Regroup people. Allowed only before the first financial record (core contract). */
export function setGroups(id: ID, groups: { memberIds: ID[] }[]) {
  const arrangement = groups.map((g) => ({
    memberIds: [...g.memberIds],
    fallbackGroupId: newId('g'),
    fallbackServerGroupId: newId('sg'),
  }));
  enqueueOp(makeOp((base) => {
    const h = base.households.find((x) => x.id === id);
    if (!h || h.sync?.frozen) return { next: base, changed: false };
    return { next: replaceHousehold(base, id, regroupWithIds(h, arrangement, true)), changed: true };
  }));
}

type GroupWithFallbackIds = { memberIds: ID[]; fallbackGroupId?: ID; fallbackServerGroupId?: ID };

function regroupWithIds(h: Household, groups: GroupWithFallbackIds[], reconcileWithLivePeople = false): Household {
  if (hasFinancialHistory(h)) throw new Error('Groups are fixed once money is recorded.');
  const livePeople = new Set(h.people.map((p) => p.id));
  const assigned = new Set<ID>();
  const kept: GroupWithFallbackIds[] = [];
  for (const g of groups) {
    const memberIds: ID[] = [];
    for (const pid of g.memberIds) {
      if (!livePeople.has(pid)) {
        if (!reconcileWithLivePeople) throw new Error('Unknown person in group.');
        continue;
      }
      if (assigned.has(pid)) continue;
      assigned.add(pid);
      memberIds.push(pid);
    }
    if (memberIds.length) kept.push({ ...g, memberIds });
  }
  for (const p of h.people) {
    if (assigned.has(p.id)) continue;
    if (!reconcileWithLivePeople) throw new Error('Missing person in group.');
    assigned.add(p.id);
    kept.push({ memberIds: [p.id], fallbackGroupId: p.unitId });
  }
  if (kept.length > MAX_GROUPS) throw new Error(`Up to ${MAX_GROUPS} groups.`);
  if (kept.some((g) => g.memberIds.length > maxGroupSize())) throw new Error(`A group is up to ${maxGroupSize()} people.`);
  const used = new Set<Group['color']>();
  const prior = kept.map((g) => h.groups.find((old) => old.memberIds.includes(g.memberIds[0])));
  const next: Group[] = kept.map((g, i) => {
    const before = prior[i] && prior.indexOf(prior[i]) === i ? prior[i] : undefined;
    const color = before && !used.has(before.color)
      ? before.color
      : GROUP_COLORS.find((x) => !used.has(x) && !prior.some((p, j) => j > i && p?.color === x))
        ?? GROUP_COLORS.find((x) => !used.has(x))!;
    used.add(color);
    if (g.memberIds.length === 1) {
      const person = h.people.find((p) => p.id === g.memberIds[0]);
      return { id: person?.unitId ?? before?.id ?? g.fallbackGroupId ?? newId('g'), color, memberIds: g.memberIds };
    }
    const samePair = h.groups.find((old) => old.memberIds.length > 1 && old.memberIds.length === g.memberIds.length && g.memberIds.every((m) => old.memberIds.includes(m)));
    return samePair
      ? { id: samePair.id, serverGroupId: samePair.serverGroupId ?? g.fallbackServerGroupId ?? newId('sg'), color, memberIds: g.memberIds }
      : { id: g.fallbackGroupId ?? newId('g'), serverGroupId: g.fallbackServerGroupId ?? newId('sg'), color, memberIds: g.memberIds };
  });
  const people = h.people.map((p) => ({ ...p, groupId: next.find((g) => g.memberIds.includes(p.id))!.id }));
  const result = { ...h, groups: next, people };
  // Fail closed: never persist a regrouping that leaves orphaned members or breaks ledger invariants.
  reduce(result);
  return result;
}

/**
 * The household with people arranged into `groups` (one to `maxGroupSize()` people each). A one-person group is
 * keyed by that person's settlement unit; a shared group keeps its ids while it holds the same people.
 */
export function regroup(h: Household, groups: { memberIds: ID[] }[]): Household {
  return regroupWithIds(h, groups);
}

/** Someone added by mistake can go while they haven't joined and no record mentions them. */
export function canRemovePerson(h: Household, personId: ID): boolean {
  const p = h.people.find((x) => x.id === personId);
  if (!p || p.id === h.youId || p.joined || isPersonReferenced(h, personId)) return false;
  const group = h.groups.find((g) => g.id === p.groupId);
  // Leaving a shared group changes that group, which is only allowed before any money.
  return !(group && group.memberIds.length > 1 && hasFinancialHistory(h));
}

/** Removes a person from a household that lives only on this device. */
export function removePerson(id: ID, personId: ID) {
  enqueueOp(makeOp((base) => {
    const h = base.households.find((x) => x.id === id);
    if (!h || h.sync?.frozen || !canRemovePerson(h, personId)) return { next: base, changed: false };
    const groups = h.groups
      .map((g) => {
        if (!g.memberIds.includes(personId)) return g;
        const memberIds = g.memberIds.filter((m) => m !== personId);
        // A pair that becomes one person pays through that person's own unit again.
        if (memberIds.length !== 1) return { ...g, memberIds };
        const left = h.people.find((p) => p.id === memberIds[0]);
        return { id: left?.unitId ?? g.id, color: g.color, memberIds };
      })
      .filter((g) => g.memberIds.length > 0);
    const people = h.people.filter((p) => p.id !== personId)
      .map((p) => ({ ...p, groupId: groups.find((g) => g.memberIds.includes(p.id))!.id }));
    return { next: replaceHousehold(base, id, { ...h, people, groups }), changed: true };
  }));
}

export function setGroupColor(id: ID, groupId: ID, color: Group['color']) {
  enqueueOp(makeOp((base) => {
    const h = base.households.find((x) => x.id === id);
    if (!h || h.sync?.frozen) return { next: base, changed: false };
    const target = h.groups.find((g) => g.id === groupId);
    if (!target || target.color === color || h.groups.some((g) => g.id !== groupId && g.color === color)) {
      return { next: base, changed: false };
    }
    return {
      next: replaceHousehold(base, id, { ...h, groups: h.groups.map((g) => (g.id === groupId ? { ...g, color } : g)) }),
      changed: true,
    };
  }));
}

export function addPerson(id: ID, name: string): ID | null {
  const pid = newId('p');
  const gid = newId('g');
  const trimmed = name.trim();
  const applied = enqueueOp(makeOp((base) => {
    const h = base.households.find((x) => x.id === id);
    if (!h || h.sync?.frozen || h.groups.length >= MAX_GROUPS || h.people.some((p) => p.id === pid)) {
      return { next: base, changed: false };
    }
    const used = new Set(h.groups.map((g) => g.color));
    const color = GROUP_COLORS.find((c) => !used.has(c))!;
    const nextH: Household = {
      ...h,
      groups: [...h.groups, { id: gid, color, memberIds: [pid] }],
      people: [...h.people, { id: pid, name: trimmed, groupId: gid, joined: false, unitId: gid }],
    };
    return { next: replaceHousehold(base, id, nextH), changed: true };
  }));
  return applied ? pid : null;
}

// ---------- ledger writes ----------

export class SaveError extends Error {}
export const FROZEN_HISTORY_MESSAGE = 'This household is read-only. You can still view its history.';

/**
 * Appends a validated event inside the storage lock against the latest persisted household state,
 * writing to disk BEFORE committing to memory and resolving. If the write fails, both storage and
 * memory stay cleanly rolled back and a SaveError is thrown.
 */
async function append(
  householdId: ID,
  buildEvent: (h: Household) => LedgerEvent,
  label: string,
): Promise<ID> {
  clearDrainTimer();
  let shouldNotify = false;
  let shouldRescheduleDrain = false;
  try {
    return await withStorageLock(async () => {
      const batch = pendingOps.slice();
      const disk = await readDisk();
      if (disk.status === 'unreadable') {
        throw new SaveError(STORAGE_FAILURE_MESSAGE);
      }
      const freshDisk = disk.state;
      const base = applyOps(freshDisk, batch).next;
      const visible = partitionByAccount(base, account).next;
      const h = visible.households.find((x) => x.id === householdId);
      if (!h) {
        committed = freshDisk;
        state = projectState(freshDisk, pendingOps, state.activeId, state.recent, true);
        shouldNotify = true;
        shouldRescheduleDrain = pendingOps.length > 0;
        throw new SaveError('Household not found.');
      }
      // The current membership wins over a draft opened before the archive arrived.
      // Refuse before validation, persistence, balance changes or success/Undo feedback.
      if (h.sync?.frozen) {
        committed = freshDisk;
        state = projectState(freshDisk, pendingOps, state.activeId, state.recent, true);
        shouldNotify = true;
        shouldRescheduleDrain = pendingOps.length > 0;
        throw new SaveError(FROZEN_HISTORY_MESSAGE);
      }
      let stamped: LedgerEvent;
      let nextH: Household;
      let nextLedger: ReturnType<typeof reduce>;
      try {
        stamped = stamp(buildEvent(h));
        nextH = { ...h, events: [...h.events, stamped] };
        nextLedger = reduce(nextH);
      } catch (err) {
        shouldRescheduleDrain = pendingOps.length > 0;
        throw err;
      }
      const nextPersisted: PersistedState = {
        ...visible,
        households: visible.households.map((x) => (x.id === householdId ? nextH : x)),
      };
      try {
        await AsyncStorage.setItem(STORAGE_KEY, serialize(nextPersisted));
      } catch {
        throw new SaveError(STORAGE_FAILURE_MESSAGE);
      }
      ledgerCache.set(nextH, nextLedger);
      dropOps(batch);
      committed = nextPersisted;
      const nextRecent = [...state.recent.slice(-9), { eventId: stamped.id, householdId, at: stamped.at, label }];
      state = projectState(committed, pendingOps, state.activeId, nextRecent, true);
      shouldNotify = true;
      shouldRescheduleDrain = pendingOps.length > 0;
      return stamped.id;
    });
  } finally {
    if (shouldNotify) notify();
    if (shouldRescheduleDrain) scheduleDrain();
  }
}

const baseEvent = (h: Household) => ({ id: newId('e'), at: Date.now(), by: h.youId });

export function addExpense(h: Household, content: ExpenseContent, label: string) {
  return append(h.id, (fresh) => ({ ...baseEvent(fresh), kind: 'expenseAdded', recordId: newId('r'), content }), label);
}

export function reviseExpense(h: Household, recordId: ID, content: ExpenseContent, reason: string | undefined, label: string) {
  return append(h.id, (fresh) => {
    // The edit replaces the revision currently applied: the latest one for this record.
    const head = [...fresh.events].reverse().find((e) => e.recordId === recordId && (e.kind === 'expenseAdded' || e.kind === 'expenseRevised'));
    const basis = head ? { kind: 'parent' as const, parentEventId: head.id } : undefined;
    return { ...baseEvent(fresh), kind: 'expenseRevised', recordId, content, reason, basis };
  }, label);
}

/**
 * Settles a contest (two edits of the same version) by keeping `keepEventId`. It pairs with the
 * newest other standing version, the way the server resolves contests.
 */
export function keepVersion(h: Household, recordId: ID, keepEventId: ID, label: string) {
  return append(h.id, (fresh) => {
    const r = ledgerOf(fresh).byId[recordId];
    if (!r?.contested?.includes(keepEventId)) throw new SaveError('Someone already settled this.');
    const other = [...r.contested].reverse().find((x) => x !== keepEventId)!;
    const [firstEventId, secondEventId] = [keepEventId, other].sort();
    const content = r.revisions.find((v) => v.eventId === keepEventId)!.content;
    const basis = { kind: 'resolution' as const, firstEventId, secondEventId };
    return r.kind === 'opening'
      ? { ...baseEvent(fresh), kind: 'openingRevised', recordId, content: content as OpeningContent, basis }
      : { ...baseEvent(fresh), kind: 'expenseRevised', recordId, content: content as ExpenseContent, basis };
  }, label);
}

export function recordSettlement(h: Household, content: SettlementContent, label: string) {
  return append(h.id, (fresh) => ({ ...baseEvent(fresh), kind: 'settlementRecorded', recordId: newId('r'), content }), label);
}

export function flagSettlement(h: Household, recordId: ID, reason?: string) {
  return append(h.id, (fresh) => ({ ...baseEvent(fresh), kind: 'settlementFlagged', recordId, reason }), 'Repayment flagged');
}

export function setOpeningBalance(h: Household, entries: OpeningEntry[], note?: string) {
  return append(h.id, (fresh) => ({
    ...baseEvent(fresh), kind: 'openingBalanceSet', recordId: newId('r'), content: { entries, note, date: todayISO() },
  }), 'Opening balance');
}

export function voidRecord(h: Household, recordId: ID, reason: string, label: string) {
  return append(h.id, (fresh) => ({ ...baseEvent(fresh), kind: 'recordVoided', recordId, reason }), label);
}

export function restoreRecord(h: Household, recordId: ID, label: string) {
  return append(h.id, (fresh) => ({ ...baseEvent(fresh), kind: 'recordRestored', recordId }), label);
}

/**
 * Durably removes an event inside the storage lock only while it is inside its undo window
 * and has not been shared. Throws SaveError if storage write fails so the entry remains intact
 * in both memory and disk and can be retried immediately.
 */
export async function undo(eventId: ID): Promise<boolean> {
  clearDrainTimer();
  let shouldNotify = false;
  let shouldRescheduleDrain = false;
  try {
    return await withStorageLock(async () => {
      const r = state.recent.find((x) => x.eventId === eventId);
      if (!r) {
        shouldRescheduleDrain = pendingOps.length > 0;
        return false;
      }
      const batch = pendingOps.slice();
      const disk = await readDisk();
      if (disk.status === 'unreadable') {
        throw new SaveError(STORAGE_FAILURE_MESSAGE);
      }
      const freshDisk = disk.state;
      const base = applyOps(freshDisk, batch).next;
      const visible = partitionByAccount(base, account).next;
      const h = visible.households.find((x) => x.id === r.householdId);
      const ev = h?.events.find((e) => e.id === eventId);
      if (!h || !ev || h.sync?.frozen || ev.seq !== undefined || isSending(eventId) || !canUndoInHousehold(h, eventId, Date.now())) {
        committed = freshDisk;
        const nextRecent = state.recent.filter((x) => x.eventId !== eventId);
        state = projectState(freshDisk, pendingOps, state.activeId, nextRecent, true);
        shouldNotify = true;
        shouldRescheduleDrain = pendingOps.length > 0;
        return false;
      }
      const nextH: Household = { ...h, events: h.events.filter((e) => e.id !== eventId) };
      const nextPersisted: PersistedState = {
        ...visible,
        households: visible.households.map((x) => (x.id === h.id ? nextH : x)),
        undone: recordUndone(visible.undone, eventId, Date.now()),
      };
      try {
        await AsyncStorage.setItem(STORAGE_KEY, serialize(nextPersisted));
      } catch {
        throw new SaveError(STORAGE_FAILURE_MESSAGE);
      }
      dropOps(batch);
      committed = nextPersisted;
      const nextRecent = state.recent.filter((x) => x.eventId !== eventId);
      state = projectState(committed, pendingOps, state.activeId, nextRecent, true);
      shouldNotify = true;
      shouldRescheduleDrain = pendingOps.length > 0;
      return true;
    });
  } finally {
    if (shouldNotify) notify();
    if (shouldRescheduleDrain) scheduleDrain();
  }
}

export function markSeen(householdId: ID, eventIds: ID[]) {
  if (!eventIds.length) return;
  const ids = [...eventIds];
  const at = Date.now();
  enqueueOp(makeOp((base) => {
    const h = base.households.find((x) => x.id === householdId);
    if (!h) return { next: base, changed: false };
    const valid = new Set(h.events.map((e) => e.id));
    let changed = false;
    const seen = { ...h.seen };
    for (const id of ids) {
      if (!valid.has(id) || seen[id]?.[h.youId]) continue;
      seen[id] = { ...(seen[id] ?? {}), [h.youId]: at };
      changed = true;
    }
    if (!changed) return { next: base, changed: false };
    return { next: replaceHousehold(base, householdId, { ...h, seen }), changed: true };
  }));
}

// ---------- prefs and session ----------

export function setPrefs(p: Partial<Prefs>) {
  const patch = { ...p };
  enqueueOp(makeOp((base) => {
    const nextPrefs = { ...base.prefs, ...patch };
    if (nextPrefs.hideAmounts === base.prefs.hideAmounts
      && nextPrefs.appearance === base.prefs.appearance
      && nextPrefs.notifications === base.prefs.notifications) {
      return { next: base, changed: false };
    }
    return { next: { ...base, prefs: nextPrefs }, changed: true };
  }));
}

export function signOut(mode: 'lock' | 'erase') {
  if (mode === 'lock') {
    enqueueOp(makeOp((base) => {
      if (base.locked) return { next: base, changed: false };
      return { next: { ...base, locked: true }, changed: true };
    }));
  } else {
    enqueueOp(makeOp((base) => ({
      next: { ...initialPersisted, prefs: base.prefs },
      changed: true,
    }), { setsActive: true }));
  }
}

export function unlock() {
  enqueueOp(makeOp((base) => {
    if (!base.locked) return { next: base, changed: false };
    return { next: { ...base, locked: false }, changed: true };
  }));
}

export function leaveHousehold(id: ID) {
  removeHousehold(id);
}
