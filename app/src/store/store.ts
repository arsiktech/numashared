// Local-first household store. Every change is an appended ledger event, validated by the core
// before it is accepted. State persists on the device; sync plugs in behind `syncState` later.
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
import { showToast } from './ui';
import { currentCopy, rebasePending } from './tabs';
import { isPersonReferenced, stamp } from '../sync/mapping';
import { isSending, prepareSyncSetup } from '../sync/engine';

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

const STORAGE_KEY = 'numa-shared/state/v1';

const initial: State = {
  version: 1,
  households: [],
  activeId: null,
  prefs: { hideAmounts: false, appearance: 'system', notifications: true },
  locked: false,
  recent: [],
};

let state: State = initial;
let hydrated = false;
const listeners = new Set<() => void>();

function notify() {
  for (const l of listeners) l();
}

function emit() {
  notify();
  schedulePersist();
}

const web = typeof window !== 'undefined' && typeof window.addEventListener === 'function' && typeof document !== 'undefined';
let lastSaved = { raw: null as string | null, state: initial };
let writeQueue: Promise<void> = Promise.resolve();
let persistTimer: ReturnType<typeof setTimeout> | null = null;
let dirty = false;
const writeFailure = 'Couldn’t save on this device. Free up some space, then try again.';

function readSnapshot(raw: string | null): State {
  if (raw === null) return initial;
  const saved = JSON.parse(raw) as Partial<State>;
  if (saved.version !== 1 || !Array.isArray(saved.households)) throw new SaveError('Cannot read saved households.');
  return { ...initial, ...saved, recent: [] };
}

async function writeSnapshot(snapshot: State) {
  const { recent: _recent, ...rest } = snapshot;
  const data = JSON.stringify(rest);
  try {
    await AsyncStorage.setItem(STORAGE_KEY, data);
    if (web) lastSaved = { raw: data, state: snapshot };
  } catch {
    throw new SaveError(writeFailure);
  }
}

// A notification can be delayed, skipped or already obsolete. Always read the current value
// inside the lock. Ledger writes run entirely inside this same queue, so no uncommitted local
// expense needs to be unioned into a remote snapshot (that would also resurrect an Undo).
async function refreshFromStorage() {
  const raw = await AsyncStorage.getItem(STORAGE_KEY);
  if (raw === lastSaved.raw) return;
  const disk = readSnapshot(raw);
  const saved = dirty ? rebasePending(lastSaved.state, state, disk) : disk;
  lastSaved = { raw, state: disk };
  const visible = (id: ID | null) => saved.households.some((h) => h.id === id);
  const activeId = visible(state.activeId) ? state.activeId : visible(saved.activeId) ? saved.activeId : saved.households[0]?.id ?? null;
  state = { ...saved, activeId, recent: state.recent };
  applyAccount();
  notify();
}

// Serialize the read, validation and durable write, not just setItem. The lock is origin-wide
// on web. Never hold it while waiting for the network.
function storageTask<T>(work: () => Promise<T>): Promise<T> {
  const run = async () => {
    if (web) {
      try { await refreshFromStorage(); } catch { throw new SaveError(writeFailure); }
    }
    return work();
  };
  const task = writeQueue.then(async () => {
    let started = false;
    try {
      const locks = web && window.navigator?.locks;
      if (locks) return await locks.request(STORAGE_KEY, () => {
        started = true;
        return run();
      });
    } catch (error) {
      // Restricted contexts can deny even reading locks. Only acquisition can fall
      // back to the per-tab queue. A failing write must never execute a second time.
      if (started) throw error;
    }
    return run();
  });
  writeQueue = task.then(() => {}, () => {});
  return task;
}

export const refreshLocalState = () => storageTask(async () => {});

function persisted() {
  dirty = false;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = null;
}

async function persistState() {
  const snapshot = state;
  await writeSnapshot(snapshot);
  if (state === snapshot) persisted();
}

export const flushPersistence = () => storageTask(persistState);

// Ledger writes already use storageTask. Synchronous local edits must not change
// the approved roster while its final write is in flight.
let committingSetup: ID | undefined;
const sharingMessage = 'Sharing this household. Try again in a moment.';

function requireEditableRoster(id: ID) {
  if (committingSetup === id) throw new SaveError(sharingMessage);
}

/** Save the local household first. Until it has been checked again, even a cold
 * restart with no space left for another write must see a local-only household. */
export function persistSyncSetup(householdId: ID, getOwner: () => string) {
  return storageTask(async () => {
    const accountId = getOwner();
    const previous = state;
    const local = previous.households.find((h) => h.id === householdId);
    if (!local || previous.locked) throw new SaveError('Household not found.');
    const wrongAccount = () => account !== undefined && account !== accountId;
    if (wrongAccount() || (local.sync?.accountId && local.sync.accountId !== accountId)) throw new SaveError('Account changed.');
    if (local.sync) return local.id;

    await persistState();
    if (wrongAccount() || state.locked || !state.households.includes(local)) {
      await persistState();
      throw new SaveError('Household changed. Try sharing again.');
    }
    if (getOwner() !== accountId) throw new SaveError('Account changed.');
    const ready = prepareSyncSetup(local);
    const next = { ...ready, sync: { ...ready.sync, accountId } };
    const replace = (s: State): State => ({
      ...s,
      households: s.households.map((h) => h === local ? next : h),
      activeId: s.activeId === previous.activeId ? next.id : s.activeId,
      recent: next.id === local.id ? s.recent : s.recent.filter((r) => r.householdId !== local.id),
    });
    const current = state;
    const saved = replace(current);
    committingSetup = householdId;
    try { await writeSnapshot(saved); } finally { committingSetup = undefined; }
    if (state === current) {
      state = saved;
      persisted();
    } else {
      state = replace(state);
    }
    // A session change during the commit must park the newly shared copy
    // before notifying subscribers of the other account.
    if (wrongAccount()) applyAccount();
    notify();
    return next.id;
  });
}

/** Background changes (preferences, sync, seen marks) are batched; a failure is still shown. */
function schedulePersist(retry = false) {
  if (!hydrated) return;
  dirty = true;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistTimer = null;
    flushPersistence().catch(() => {
      showToast(writeFailure);
      if (!retry && dirty && !persistTimer) schedulePersist(true);
    });
  }, retry ? 1000 : 150);
}

export async function hydrate(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    // Remember even unreadable bytes so the next write can replace them. If another
    // tab repairs storage first, rebase local changes against the empty starting state.
    try { state = readSnapshot(raw); } catch { state = initial; }
    if (web) lastSaved = { raw, state };
  } catch {
    // A broken saved state must never block the app; start empty.
  }
  hydrated = true;
  applyAccount();
  notify();
}

if (web) {
  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE_KEY || !hydrated) return;
    void refreshLocalState().catch(() => showToast('Couldn’t read changes from another tab.'));
  });
}

// ---------- which account's households are shown ----------

const UNKNOWN_ACCOUNT = '?';
/** The signed-in account the runtime last reported; undefined until it has. */
let account: string | null | undefined;

const ownerOf = (h: Household) => h.sync?.accountId ?? UNKNOWN_ACCOUNT;

/**
 * Shows the shared households of `accountId` (null: signed out or the session expired) and parks
 * every other account's, so one person's households never show under another's sign-in.
 * Households that live only on this device are always shown.
 */
export function showAccount(accountId: string | null) {
  account = accountId;
  if (hydrated) applyAccount();
}

function applyAccount() {
  if (account === undefined) return;
  const parked: Record<string, Household[]> = {};
  for (const [k, list] of Object.entries(state.parked ?? {})) parked[k] = [...list];
  const visible: Household[] = [];
  const pool = [...state.households, ...(account ? parked[account] ?? [] : [])];
  if (account) delete parked[account];
  for (const h of pool) {
    if (!h.sync) { visible.push(h); continue; }
    // A copy from before households recorded their account, shown under the session that was
    // already signed in, is that account's.
    const owner: string = ownerOf(h) === UNKNOWN_ACCOUNT && account && state.households.includes(h) ? account : ownerOf(h);
    const kept = owner === h.sync.accountId ? h : { ...h, sync: { ...h.sync, accountId: owner === UNKNOWN_ACCOUNT ? undefined : owner } };
    if (owner === account) visible.push(kept);
    else (parked[owner] ??= []).push(kept);
  }
  const unchanged = visible.length === state.households.length && visible.every((h, i) => h === state.households[i])
    && Object.keys(parked).length === Object.keys(state.parked ?? {}).length;
  if (unchanged) return;
  const activeId = visible.some((h) => h.id === state.activeId) ? state.activeId : (visible[0]?.id ?? null);
  set({ ...state, households: visible, parked, activeId });
}

/** Sign-out: removes an account's shared households from this device, shown or parked. */
export function forgetAccount(accountId: string) {
  const parked = { ...state.parked };
  delete parked[accountId];
  const rest = state.households.filter((h) => !h.sync || (h.sync.accountId ?? accountId) !== accountId);
  const keptIds = new Set(rest.map((h) => h.id));
  set({
    ...state,
    parked,
    households: rest,
    recent: state.recent.filter((r) => keptIds.has(r.householdId)),
    activeId: rest.some((h) => h.id === state.activeId) ? state.activeId : (rest[0]?.id ?? null),
  });
}

/** For the sync runtime: legacy copies the server confirms as this account's come back into view. */
export function claimParked(accountId: string, potIds: ID[]) {
  const unknown = state.parked?.[UNKNOWN_ACCOUNT] ?? [];
  const mine = unknown.filter((h) => potIds.includes(h.id));
  if (!mine.length || account !== accountId) return;
  const parked = { ...state.parked, [UNKNOWN_ACCOUNT]: unknown.filter((h) => !potIds.includes(h.id)) };
  const claimed = mine.map((h) => ({ ...h, sync: { ...h.sync!, accountId } }));
  set({ ...state, parked, households: [...state.households, ...claimed], activeId: state.activeId ?? claimed[0].id });
}

function set(next: State) {
  state = next;
  emit();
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
  set({ ...state, households: [...state.households, h], activeId: h.id, locked: false });
  return h.id;
}

export function loadSample(): ID {
  const h = sampleHousehold(Date.now());
  const others = state.households.filter((x) => x.id !== h.id);
  set({ ...state, households: [...others, h], activeId: h.id, locked: false });
  return h.id;
}

export function switchHousehold(id: ID) { set({ ...state, activeId: id, locked: false }); }

function updateHousehold(id: ID, fn: (h: Household) => Household) {
  if (committingSetup === id) { showToast(sharingMessage); return; }
  set({ ...state, households: state.households.map((h) => (h.id === id ? fn(h) : h)) });
}

export function renameHousehold(id: ID, name: string) { updateHousehold(id, (h) => ({ ...h, name })); }

/** For the sync runtime: replace (or add) a household as the server shaped it. */
export function putHousehold(h: Household) {
  // A sync that finishes after its account signed out must not bring the household back into view.
  if (h.sync?.accountId && account !== undefined && h.sync.accountId !== account) {
    const list = (state.parked?.[h.sync.accountId] ?? []).filter((x) => x.id !== h.id);
    set({ ...state, parked: { ...state.parked, [h.sync.accountId]: [...list, h] } });
    return;
  }
  requireEditableRoster(h.id);
  const exists = state.households.some((x) => x.id === h.id);
  set({
    ...state,
    households: exists ? state.households.map((x) => (x.id === h.id ? h : x)) : [...state.households, h],
    activeId: state.activeId ?? h.id,
  });
}

export function removeHousehold(id: ID) {
  requireEditableRoster(id);
  const rest = state.households.filter((h) => h.id !== id);
  set({
    ...state,
    households: rest,
    recent: state.recent.filter((r) => r.householdId !== id),
    activeId: state.activeId === id ? (rest[0]?.id ?? null) : state.activeId,
  });
}

/**
 * The currency is fixed once the first financial record exists, and once the household is shared
 * (the server fixed it when the household moved there).
 */
export const currencyLocked = (h: Household) => hasFinancialHistory(h) || !!h.sync;

export function setCurrency(id: ID, currency: string) {
  updateHousehold(id, (h) => (currencyLocked(h) ? h : { ...h, currency }));
}

// Only one ledger write runs at a time. Setup guards must see its references while
// storage is pending, even though subscribers and the Undo lane cannot see the event yet.
let writing: Household | undefined;
function pendingLedger(h: Household) {
  return writing?.id === h.id && writing.youId === h.youId ? writing : undefined;
}

export function hasFinancialHistory(h: Household) {
  return h.events.length > 0 || !!pendingLedger(h)?.events.length;
}

/** Regroup people. Allowed only before the first financial record (core contract). */
export function setGroups(id: ID, groups: { memberIds: ID[] }[]) {
  requireEditableRoster(id);
  updateHousehold(id, (h) => regroup(h, groups));
}

/**
 * The household with people arranged into `groups` (one to `maxGroupSize()` people each). A one-person group is
 * keyed by that person's settlement unit; a shared group keeps its ids while it holds the same people.
 */
export function regroup(h: Household, groups: { memberIds: ID[] }[]): Household {
  if (hasFinancialHistory(h)) throw new Error('Groups are fixed once money is recorded.');
  const kept = groups.filter((g) => g.memberIds.length).slice(0, MAX_GROUPS);
  if (kept.some((g) => g.memberIds.length > maxGroupSize())) throw new Error(`A group is up to ${maxGroupSize()} people.`);
  const used = new Set<Group['color']>();
  const prior = kept.map((g) => h.groups.find((old) => old.memberIds.includes(g.memberIds[0])));
  const next: Group[] = kept.map((g, i) => {
    const before = prior[i] && prior.indexOf(prior[i]) === i ? prior[i] : undefined;
    const color = before && !used.has(before.color) ? before.color : GROUP_COLORS.find((x) => !used.has(x) && !prior.some((p, j) => j > i && p?.color === x))!;
    used.add(color);
    if (g.memberIds.length === 1) {
      const person = h.people.find((p) => p.id === g.memberIds[0]);
      return { id: person?.unitId ?? before?.id ?? newId('g'), color, memberIds: g.memberIds };
    }
    const samePair = h.groups.find((old) => old.memberIds.length > 1 && old.memberIds.length === g.memberIds.length && g.memberIds.every((m) => old.memberIds.includes(m)));
    return samePair
      ? { id: samePair.id, serverGroupId: samePair.serverGroupId ?? newId('sg'), color, memberIds: g.memberIds }
      : { id: newId('g'), serverGroupId: newId('sg'), color, memberIds: g.memberIds };
  });
  const people = h.people.map((p) => ({ ...p, groupId: next.find((g) => g.memberIds.includes(p.id))!.id }));
  return { ...h, groups: next, people };
}

/** Someone added by mistake can go while they haven't joined and no record mentions them. */
export function canRemovePerson(h: Household, personId: ID): boolean {
  const p = h.people.find((x) => x.id === personId);
  if (!p || p.id === h.youId || p.joined || isPersonReferenced(h, personId)) return false;
  const pending = pendingLedger(h);
  if (pending && isPersonReferenced(pending, personId)) return false;
  const group = h.groups.find((g) => g.id === p.groupId);
  // Leaving a shared group changes that group, which is only allowed before any money.
  return !(group && group.memberIds.length > 1 && hasFinancialHistory(h));
}

/** Removes a person from a household that lives only on this device. */
export function removePerson(id: ID, personId: ID) {
  requireEditableRoster(id);
  updateHousehold(id, (h) => {
    if (!canRemovePerson(h, personId)) return h;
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
    return { ...h, people, groups };
  });
}

export function setGroupColor(id: ID, groupId: ID, color: Group['color']) {
  updateHousehold(id, (h) => {
    if (h.groups.some((g) => g.id !== groupId && g.color === color)) return h;
    return { ...h, groups: h.groups.map((g) => (g.id === groupId ? { ...g, color } : g)) };
  });
}

export function addPerson(id: ID, name: string): ID | null {
  requireEditableRoster(id);
  let pid: ID | null = null;
  updateHousehold(id, (h) => {
    if (h.groups.length >= MAX_GROUPS) return h;
    const used = new Set(h.groups.map((g) => g.color));
    const color = GROUP_COLORS.find((c) => !used.has(c))!;
    const gid = newId('g');
    pid = newId('p');
    return {
      ...h,
      groups: [...h.groups, { id: gid, color, memberIds: [pid] }],
      people: [...h.people, { id: pid, name: name.trim(), groupId: gid, joined: false, unitId: gid }],
    };
  });
  return pid;
}

// ---------- ledger writes ----------

export class SaveError extends Error {}
export const FROZEN_HISTORY_MESSAGE = 'This household is read-only. You can still view its history.';

/** Publish a ledger change only once durable. Preserve any sync or UI updates made while
 * native storage was writing, even if the account was parked in the meantime. */
async function commitEvents(h: Household, change: (events: LedgerEvent[]) => LedgerEvent[]) {
  const next = { ...h, events: change(h.events) };
  ledgerCache.set(next, reduce(next));
  const previous = state;
  const saved = { ...state, households: state.households.map((x) => x === h ? next : x) };
  writing = next;
  try { await writeSnapshot(saved); } finally { writing = undefined; }
  if (state === previous) {
    state = saved;
    persisted();
    return;
  }
  const target = currentCopy(h, previous, state);
  const update = (x: Household) => {
    if (x !== target) return x;
    if (x === h) return next;
    const updated = { ...x, currency: h.currency, events: change(x.events) };
    ledgerCache.set(updated, reduce(updated));
    return updated;
  };
  state = {
    ...state,
    households: state.households.map(update),
    parked: state.parked && Object.fromEntries(Object.entries(state.parked).map(([id, list]) => [id, list.map(update)])),
  };
}

function append(opened: Household, event: LedgerEvent, label: string): Promise<ID> {
  return storageTask(async () => {
    const householdId = opened.id;
    const h = state.households.find((x) => x.id === householdId);
    if (!h || state.locked || h.youId !== event.by || h.currency !== opened.currency) throw new SaveError('Household not found.');
    if (h.sync?.frozen) throw new SaveError(FROZEN_HISTORY_MESSAGE);
    if (opened.sync?.accountId && ownerOf(h) !== ownerOf(opened)) throw new SaveError('Account changed.');
    const stamped = stamp({ ...event, at: Date.now() });
    await commitEvents(h, (events) => [...events, stamped]);
    if (state.households.some((x) => x.id === householdId && x.youId === h.youId && x.events.some((e) => e.id === event.id))) {
      state = { ...state, recent: [...state.recent.slice(-9), { eventId: event.id, householdId, at: stamped.at, label }] };
    }
    notify();
    return event.id;
  });
}

const base = (h: Household) => ({ id: newId('e'), at: Date.now(), by: h.youId });

export function addExpense(h: Household, content: ExpenseContent, label: string) {
  return append(h, { ...base(h), kind: 'expenseAdded', recordId: newId('r'), content }, label);
}

export function reviseExpense(h: Household, recordId: ID, content: ExpenseContent, reason: string | undefined, label: string) {
  // The edit replaces the revision currently applied: the latest one for this record.
  const head = [...h.events].reverse().find((e) => e.recordId === recordId && (e.kind === 'expenseAdded' || e.kind === 'expenseRevised'));
  const basis = head ? { kind: 'parent' as const, parentEventId: head.id } : undefined;
  return append(h, { ...base(h), kind: 'expenseRevised', recordId, content, reason, basis }, label);
}

/**
 * Settles a contest (two edits of the same version) by keeping `keepEventId`. It pairs with the
 * newest other standing version, the way the server resolves contests.
 */
export function keepVersion(h: Household, recordId: ID, keepEventId: ID, label: string) {
  const r = ledgerOf(h).byId[recordId];
  if (!r?.contested?.includes(keepEventId)) throw new SaveError('Someone already settled this.');
  const other = [...r.contested].reverse().find((x) => x !== keepEventId)!;
  const [firstEventId, secondEventId] = [keepEventId, other].sort();
  const content = r.revisions.find((v) => v.eventId === keepEventId)!.content;
  const basis = { kind: 'resolution' as const, firstEventId, secondEventId };
  return r.kind === 'opening'
    ? append(h, { ...base(h), kind: 'openingRevised', recordId, content: content as OpeningContent, basis }, label)
    : append(h, { ...base(h), kind: 'expenseRevised', recordId, content: content as ExpenseContent, basis }, label);
}

export function recordSettlement(h: Household, content: SettlementContent, label: string) {
  return append(h, { ...base(h), kind: 'settlementRecorded', recordId: newId('r'), content }, label);
}

export function flagSettlement(h: Household, recordId: ID, reason?: string) {
  return append(h, { ...base(h), kind: 'settlementFlagged', recordId, reason }, 'Repayment flagged');
}

export function setOpeningBalance(h: Household, entries: OpeningEntry[], note?: string) {
  return append(h, {
    ...base(h), kind: 'openingBalanceSet', recordId: newId('r'), content: { entries, note, date: todayISO() },
  }, 'Opening balance');
}

export function voidRecord(h: Household, recordId: ID, reason: string, label: string) {
  return append(h, { ...base(h), kind: 'recordVoided', recordId, reason }, label);
}

export function restoreRecord(h: Household, recordId: ID, label: string) {
  return append(h, { ...base(h), kind: 'recordRestored', recordId }, label);
}

/** Undo removes an event only while it is inside its window and has not been shared. */
export function undo(eventId: ID): Promise<boolean> {
  return storageTask(async () => {
    const r = state.recent.find((x) => x.eventId === eventId);
    const h = activeHousehold(state);
    if (!h || h.id !== r?.householdId || h.sync?.frozen || isSending(eventId) || !canUndoInHousehold(h, eventId, Date.now())) return false;
    await commitEvents(h, (events) => events.filter((e) => e.id !== eventId));
    state = { ...state, recent: state.recent.filter((x) => x.eventId !== eventId) };
    notify();
    return true;
  });
}

export function markSeen(householdId: ID, eventIds: ID[]) {
  if (committingSetup === householdId) return; // Home marks the new snapshot after publication.
  const h = state.households.find((x) => x.id === householdId);
  if (!h) return;
  let changed = false;
  const seen = { ...h.seen };
  for (const id of eventIds) {
    if (seen[id]?.[h.youId]) continue;
    seen[id] = { ...(seen[id] ?? {}), [h.youId]: Date.now() };
    changed = true;
  }
  if (changed) updateHousehold(householdId, (x) => ({ ...x, seen }));
}

// ---------- prefs and session ----------

export function setPrefs(p: Partial<Prefs>) { set({ ...state, prefs: { ...state.prefs, ...p } }); }

export function signOut(mode: 'lock' | 'erase') {
  if (mode === 'lock') set({ ...state, locked: true });
  else set({ ...initial, prefs: state.prefs });
}

export function unlock() { set({ ...state, locked: false }); }

export function leaveHousehold(id: ID) {
  removeHousehold(id);
}
