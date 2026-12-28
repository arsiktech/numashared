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
  recent: { eventId: ID; householdId: ID; accountId?: string | null; at: number; label: string }[];
  /**
   * Shared households of accounts that aren't signed in right now, by account id ('?' for copies
   * made before households recorded their account). They stay on the device, out of sight, until
   * that account signs in again.
   */
  parked?: Record<string, Household[]>;
};

const STORAGE_KEY = 'numa-shared/state/v1';
export const SAVE_FAILED_MESSAGE = 'Couldn’t save on this phone. Free up some space, then try again.';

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
let storageUnreadable = false;
let hydrateEpoch = 0;
const undoing = new Set<ID>();
const listeners = new Set<() => void>();

function notify() {
  for (const l of listeners) l();
}

function emit() {
  notify();
  schedulePersist();
}

// Durable writes and mutations go through one serialized queue, in order, so an older snapshot can
// never land after a newer one and failed writes never leak unconfirmed state to disk.
let storageActive = 0;
let storageTail: Promise<void> = Promise.resolve();
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function enqueueStorage<T>(task: () => Promise<T>): Promise<T> {
  const execute = () => {
    try { return task(); }
    catch (e) { return Promise.reject(e); }
  };
  const run = storageActive === 0 ? execute() : storageTail.then(execute);
  storageActive += 1;
  storageTail = run.then(() => { storageActive -= 1; }, () => { storageActive -= 1; });
  return run;
}

const snapshotOf = (s: State) => {
  const { recent: _recent, ...rest } = s;
  return JSON.stringify(rest);
};

function writeRaw(data: string): Promise<void> {
  if (storageUnreadable) return Promise.reject(new SaveError(SAVE_FAILED_MESSAGE));
  return AsyncStorage.setItem(STORAGE_KEY, data);
}

/** Writes the current state to the device now; resolves once it is on disk. */
function persistNow(): Promise<void> {
  if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
  if (storageUnreadable) return Promise.reject(new SaveError(SAVE_FAILED_MESSAGE));
  return enqueueStorage(async () => {
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    await writeRaw(snapshotOf(state));
  });
}

export const flushPersistence = persistNow;

/** Background changes (preferences, sync, seen marks) are batched; a failure is still shown. */
function schedulePersist() {
  if (!hydrated || storageUnreadable) return;
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    persistNow().catch(() => showToast(SAVE_FAILED_MESSAGE));
  }, 150);
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function isValidHousehold(v: unknown): v is Household {
  if (!isRecord(v)) return false;
  if (typeof v.id !== 'string' || typeof v.name !== 'string' || typeof v.currency !== 'string') return false;
  if (typeof v.youId !== 'string' || !Array.isArray(v.people) || !Array.isArray(v.groups) || !Array.isArray(v.events)) return false;
  if (v.seen !== undefined && !isRecord(v.seen)) return false;
  if (v.sync !== undefined && (!isRecord(v.sync) || (v.sync.accountId !== undefined && typeof v.sync.accountId !== 'string') || (v.sync.frozen !== undefined && typeof v.sync.frozen !== 'boolean'))) return false;
  return v.people.every((p) => isRecord(p) && typeof p.id === 'string' && typeof p.name === 'string' && typeof p.groupId === 'string')
    && v.groups.every((g) => isRecord(g) && typeof g.id === 'string' && Array.isArray(g.memberIds) && g.memberIds.every((m) => typeof m === 'string'))
    && v.events.every((e) => isRecord(e) && typeof e.id === 'string' && typeof e.kind === 'string' && typeof e.at === 'number' && typeof e.by === 'string' && typeof e.recordId === 'string');
}

function isValidPrefs(v: unknown): v is Prefs {
  if (!isRecord(v)) return false;
  if (v.hideAmounts !== undefined && typeof v.hideAmounts !== 'boolean') return false;
  if (v.notifications !== undefined && typeof v.notifications !== 'boolean') return false;
  if (v.appearance !== undefined && v.appearance !== 'system' && v.appearance !== 'light' && v.appearance !== 'dark') return false;
  return true;
}

function isValidPersistedState(v: unknown): v is Partial<State> & { version: 1; households: Household[] } {
  if (!isRecord(v) || v.version !== 1 || !Array.isArray(v.households)) return false;
  if (!v.households.every(isValidHousehold)) return false;
  if (v.activeId !== undefined && v.activeId !== null && typeof v.activeId !== 'string') return false;
  if (v.locked !== undefined && typeof v.locked !== 'boolean') return false;
  if (v.prefs !== undefined && !isValidPrefs(v.prefs)) return false;
  if (v.parked !== undefined) {
    if (!isRecord(v.parked)) return false;
    for (const list of Object.values(v.parked)) {
      if (!Array.isArray(list) || !list.every(isValidHousehold)) return false;
    }
  }
  return true;
}

export async function hydrate(): Promise<void> {
  const epoch = ++hydrateEpoch;
  let nextUnreadable = false;
  let nextState: State | null = null;
  let needsPersistLock = false;
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (epoch !== hydrateEpoch) return;
    const keepLocked = hydrated && state.locked;
    if (raw === null || raw === undefined) {
      nextUnreadable = false;
      nextState = { ...initial, locked: keepLocked };
      needsPersistLock = keepLocked;
    } else {
      const saved = JSON.parse(raw) as unknown;
      if (isValidPersistedState(saved)) {
        nextUnreadable = false;
        const locked = Boolean(saved.locked) || keepLocked;
        nextState = {
          ...initial,
          ...saved,
          prefs: { ...initial.prefs, ...saved.prefs },
          locked,
          recent: [],
        };
        needsPersistLock = keepLocked && !saved.locked;
      } else {
        nextUnreadable = true;
        nextState = { ...initial, locked: keepLocked };
      }
    }
  } catch {
    if (epoch !== hydrateEpoch) return;
    // A broken or unreadable saved state must never block the app, and must never be silently overwritten.
    const keepLocked = hydrated && state.locked;
    nextUnreadable = true;
    nextState = { ...initial, locked: keepLocked };
  }
  if (epoch !== hydrateEpoch || !nextState) return;
  if (nextUnreadable && persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
  storageUnreadable = nextUnreadable;
  state = nextState;
  hydrated = true;
  applyAccount();
  notify();
  if (needsPersistLock && !storageUnreadable) schedulePersist();
}

// On the web, two tabs share one saved state. When the other tab saves, take its version, so this
// tab's next save can't write over what was added there. Changes this tab hasn't saved yet (a save
// is pending) are kept: events are append-only, so the two lists are joined by id.
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && typeof document !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key !== STORAGE_KEY || !e.newValue || !hydrated) return;
    let saved: Partial<State>;
    try { saved = JSON.parse(e.newValue) as Partial<State>; } catch { return; }
    if (saved.version !== 1 || !Array.isArray(saved.households)) return;
    const pending = persistTimer !== null;
    const join = (theirs: Household): Household => {
      const mine = state.households.find((h) => h.id === theirs.id);
      if (!pending || !mine) return theirs;
      const known = new Set(theirs.events.map((ev) => ev.id));
      const extra = mine.events.filter((ev) => !known.has(ev.id));
      return extra.length ? { ...theirs, events: [...theirs.events, ...extra] } : theirs;
    };
    const households = saved.households.map(join);
    if (pending) households.push(...state.households.filter((h) => !saved.households!.some((x) => x.id === h.id)));
    // Each tab keeps showing the household it was on, so a screen mid-setup isn't swapped out under it.
    const activeId = households.some((h) => h.id === state.activeId) ? state.activeId : saved.activeId ?? null;
    state = { ...initial, ...saved, households, activeId, recent: state.recent } as State;
    notify();
    if (pending) schedulePersist();
    applyAccount();
  });
}

// ---------- which account's households are shown ----------

const UNKNOWN_ACCOUNT = '?';
/** The signed-in account the runtime last reported; undefined until it has. */
let account: string | null | undefined;

const ownerOf = (h: Household) => h.sync?.accountId ?? UNKNOWN_ACCOUNT;
const ownerKeyOf = (h: Household): string | null => (h.sync ? ownerOf(h) : null);
const matchesHousehold = (h: Household, id: ID, ownerKey: string | null) =>
  h.id === id && ownerKeyOf(h) === ownerKey;
const isRecentVisible = (households: Household[], locked: boolean, r: State['recent'][number]) =>
  !locked && households.some((h) => h.id === r.householdId && (r.accountId === undefined || ownerKeyOf(h) === r.accountId));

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
  const recent = state.recent.filter((r) => isRecentVisible(visible, state.locked, r));
  const unchanged = visible.length === state.households.length && visible.every((h, i) => h === state.households[i])
    && Object.keys(parked).length === Object.keys(state.parked ?? {}).length
    && recent.length === state.recent.length;
  if (unchanged) return;
  const activeId = visible.some((h) => h.id === state.activeId) ? state.activeId : (visible[0]?.id ?? null);
  set({ ...state, households: visible, parked, recent, activeId });
}

/** Sign-out: removes an account's shared households from this device, shown or parked. */
export function forgetAccount(accountId: string) {
  const parked = { ...state.parked };
  delete parked[accountId];
  const rest = state.households.filter((h) => !h.sync || (h.sync.accountId ?? accountId) !== accountId);
  set({
    ...state,
    parked,
    households: rest,
    recent: state.recent.filter((r) => isRecentVisible(rest, state.locked, r)),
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
  const exists = state.households.some((x) => x.id === h.id);
  set({
    ...state,
    households: exists ? state.households.map((x) => (x.id === h.id ? h : x)) : [...state.households, h],
    activeId: state.activeId ?? h.id,
  });
}

export function removeHousehold(id: ID) {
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
export const currencyLocked = (h: Household) => h.events.length > 0 || !!h.sync;

export function setCurrency(id: ID, currency: string) {
  updateHousehold(id, (h) => (currencyLocked(h) ? h : { ...h, currency }));
}

export function hasFinancialHistory(h: Household) { return h.events.length > 0; }

/** Regroup people. Allowed only before the first financial record (core contract). */
export function setGroups(id: ID, groups: { memberIds: ID[] }[]) {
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
  const group = h.groups.find((g) => g.id === p.groupId);
  // Leaving a shared group changes that group, which is only allowed before any money.
  return !(group && group.memberIds.length > 1 && hasFinancialHistory(h));
}

/** Removes a person from a household that lives only on this device. */
export function removePerson(id: ID, personId: ID) {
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

/**
 * Appends a validated event and commits it to memory only once it is written to the device.
 * If the write fails, in-memory state was never mutated and a SaveError is thrown, so nothing
 * is ever reported as saved that a restart would lose.
 */
async function append(householdId: ID, event: LedgerEvent, label: string): Promise<ID> {
  const initialH = state.households.find((x) => x.id === householdId);
  if (!initialH) throw new SaveError('Household not found.');
  // The current membership wins over a draft opened before the archive arrived.
  // Refuse before validation, persistence, balance changes or success/Undo feedback.
  if (initialH.sync?.frozen) throw new SaveError(FROZEN_HISTORY_MESSAGE);
  const ownerKey = ownerKeyOf(initialH);
  const stamped = stamp(event);

  return enqueueStorage(async () => {
    if (storageUnreadable) throw new SaveError(SAVE_FAILED_MESSAGE);
    const h = state.households.find((x) => matchesHousehold(x, householdId, ownerKey));
    if (!h) throw new SaveError('Household not found.');
    if (h.sync?.frozen) throw new SaveError(FROZEN_HISTORY_MESSAGE);
    if (state.locked) throw new SaveError('This device is locked.');

    const nextH: Household = { ...h, events: [...h.events, stamped] };
    const nextLedger = reduce(nextH);
    const candidate: State = {
      ...state,
      households: state.households.map((x) => (x === h ? nextH : x)),
    };
    const stateBeforeWrite = state;
    try {
      await writeRaw(snapshotOf(candidate));
    } catch {
      throw new SaveError(SAVE_FAILED_MESSAGE);
    }

    const stateChangedDuringWrite = state !== stateBeforeWrite;
    const live = state.households.find((x) => matchesHousehold(x, householdId, ownerKey));
    if (live) {
      const merged: Household = live.events.some((e) => e.id === stamped.id)
        ? live
        : { ...live, events: [...live.events, stamped] };
      if (live === h) ledgerCache.set(merged, nextLedger);
      const nextHouseholds = state.households.map((x) => (x === live ? merged : x));
      const entry = { eventId: stamped.id, householdId, accountId: ownerKey, at: stamped.at, label };
      state = {
        ...state,
        households: nextHouseholds,
        recent: isRecentVisible(nextHouseholds, state.locked, entry)
          ? [...state.recent.slice(-9), entry]
          : state.recent,
      };
    } else if (ownerKey !== null && state.parked?.[ownerKey]?.some((x) => matchesHousehold(x, householdId, ownerKey))) {
      const list = state.parked[ownerKey].map((x) =>
        matchesHousehold(x, householdId, ownerKey) && !x.events.some((e) => e.id === stamped.id)
          ? { ...x, events: [...x.events, stamped] }
          : x,
      );
      state = { ...state, parked: { ...state.parked, [ownerKey]: list } };
    }
    if (!stateChangedDuringWrite && persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    hydrateEpoch += 1;
    notify();
    if (stateChangedDuringWrite) schedulePersist();
    return stamped.id;
  });
}

const base = (h: Household) => ({ id: newId('e'), at: Date.now(), by: h.youId });

export function addExpense(h: Household, content: ExpenseContent, label: string) {
  return append(h.id, { ...base(h), kind: 'expenseAdded', recordId: newId('r'), content }, label);
}

export function reviseExpense(h: Household, recordId: ID, content: ExpenseContent, reason: string | undefined, label: string) {
  // The edit replaces the revision currently applied: the latest one for this record.
  const head = [...h.events].reverse().find((e) => e.recordId === recordId && (e.kind === 'expenseAdded' || e.kind === 'expenseRevised'));
  const basis = head ? { kind: 'parent' as const, parentEventId: head.id } : undefined;
  return append(h.id, { ...base(h), kind: 'expenseRevised', recordId, content, reason, basis }, label);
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
    ? append(h.id, { ...base(h), kind: 'openingRevised', recordId, content: content as OpeningContent, basis }, label)
    : append(h.id, { ...base(h), kind: 'expenseRevised', recordId, content: content as ExpenseContent, basis }, label);
}

export function recordSettlement(h: Household, content: SettlementContent, label: string) {
  return append(h.id, { ...base(h), kind: 'settlementRecorded', recordId: newId('r'), content }, label);
}

export function flagSettlement(h: Household, recordId: ID, reason?: string) {
  return append(h.id, { ...base(h), kind: 'settlementFlagged', recordId, reason }, 'Repayment flagged');
}

export function setOpeningBalance(h: Household, entries: OpeningEntry[], note?: string) {
  return append(h.id, {
    ...base(h), kind: 'openingBalanceSet', recordId: newId('r'), content: { entries, note, date: todayISO() },
  }, 'Opening balance');
}

export function voidRecord(h: Household, recordId: ID, reason: string, label: string) {
  return append(h.id, { ...base(h), kind: 'recordVoided', recordId, reason }, label);
}

export function restoreRecord(h: Household, recordId: ID, label: string) {
  return append(h.id, { ...base(h), kind: 'recordRestored', recordId }, label);
}

/** Undo removes an event only while it is inside its window and has not been shared. */
export function undo(eventId: ID): Promise<boolean> {
  if (state.locked || undoing.has(eventId)) return Promise.resolve(false);
  if (!state.recent.some((x) => x.eventId === eventId)) return Promise.resolve(false);
  undoing.add(eventId);
  return enqueueStorage(async () => {
    if (state.locked) return false;
    const r = state.recent.find((x) => x.eventId === eventId);
    if (!r) return false;
    const h = state.households.find((x) => x.id === r.householdId && (r.accountId === undefined || ownerKeyOf(x) === r.accountId));
    const ev = h?.events.find((e) => e.id === eventId);
    if (!h || !ev || ev.seq !== undefined || isSending(eventId) || !canUndoInHousehold(h, eventId, Date.now())) return false;
    if (storageUnreadable) throw new SaveError(SAVE_FAILED_MESSAGE);

    const ownerKey = ownerKeyOf(h);
    const nextH: Household = { ...h, events: h.events.filter((e) => e.id !== eventId) };
    const candidate: State = {
      ...state,
      households: state.households.map((x) => (x === h ? nextH : x)),
    };
    const stateBeforeWrite = state;
    try {
      await writeRaw(snapshotOf(candidate));
    } catch {
      throw new SaveError(SAVE_FAILED_MESSAGE);
    }

    const stateChangedDuringWrite = state !== stateBeforeWrite;
    const live = state.households.find((x) => matchesHousehold(x, h.id, ownerKey));
    const parkedH = !live && ownerKey !== null
      ? state.parked?.[ownerKey]?.find((x) => matchesHousehold(x, h.id, ownerKey))
      : undefined;
    const targetEv = (live ?? parkedH)?.events.find((e) => e.id === eventId);
    if ((targetEv && targetEv.seq !== undefined) || isSending(eventId)) {
      state = { ...state, recent: state.recent.filter((x) => x.eventId !== eventId) };
      notify();
      schedulePersist();
      return false;
    }

    const strip = (x: Household): Household =>
      matchesHousehold(x, h.id, ownerKey) ? { ...x, events: x.events.filter((e) => e.id !== eventId) } : x;
    const households = live ? state.households.map(strip) : state.households;
    const parked = parkedH && ownerKey !== null && state.parked
      ? { ...state.parked, [ownerKey]: state.parked[ownerKey].map(strip) }
      : state.parked;
    state = {
      ...state,
      households,
      parked,
      recent: state.recent.filter((x) => x.eventId !== eventId),
    };
    if (!stateChangedDuringWrite && persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    hydrateEpoch += 1;
    notify();
    if (stateChangedDuringWrite) schedulePersist();
    return true;
  }).finally(() => {
    undoing.delete(eventId);
  });
}

export function markSeen(householdId: ID, eventIds: ID[]) {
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
  if (mode === 'lock') set({ ...state, locked: true, recent: [] });
  else {
    hydrateEpoch += 1;
    storageUnreadable = false;
    set({ ...initial, prefs: state.prefs });
  }
}

export function unlock() { set({ ...state, locked: false }); }

export function leaveHousehold(id: ID) {
  removeHousehold(id);
}
