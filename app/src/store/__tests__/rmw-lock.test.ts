// Fail-before/pass-after tests for cross-tab locked RMW storage and durable Undo.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ExpenseContent, Household } from '@/core/types';

const STORAGE_KEY = 'numa-shared/state/v1';

type SharedBus = {
  disk: Map<string, string>;
  failNextWrites: number;
  failAllWrites: boolean;
  setItemDelayMs: number;
  setItemCalls: number;
  lockRequests: number;
  lockMode: 'exclusive-shared' | 'security-error' | 'absent';
  listeners: Map<string, Set<(e: { key: string | null; newValue: string | null }) => void>>;
  activeLock: Promise<void>;
};

function createBus(): SharedBus {
  return {
    disk: new Map<string, string>(),
    failNextWrites: 0,
    failAllWrites: false,
    setItemDelayMs: 0,
    setItemCalls: 0,
    lockRequests: 0,
    lockMode: 'exclusive-shared',
    listeners: new Map(),
    activeLock: Promise.resolve(),
  };
}

let bus: SharedBus = createBus();
let currentTabId = 'tab-a';

function makeQuotaError() {
  const err = new Error('QuotaExceededError: storage full');
  err.name = 'QuotaExceededError';
  return err;
}

const origWindow = globalThis.window;
const origDocument = globalThis.document;
const origNavigator = globalThis.navigator;

function installTabEnv(tabId: string) {
  currentTabId = tabId;
  const tabListeners = new Set<(e: { key: string | null; newValue: string | null }) => void>();
  bus.listeners.set(tabId, tabListeners);

  const mockWindow = {
    addEventListener: (type: string, fn: (e: { key: string | null; newValue: string | null }) => void) => {
      if (type === 'storage') tabListeners.add(fn);
    },
    removeEventListener: (type: string, fn: (e: { key: string | null; newValue: string | null }) => void) => {
      if (type === 'storage') tabListeners.delete(fn);
    },
  };
  Object.defineProperty(globalThis, 'window', { value: mockWindow, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: {}, configurable: true, writable: true });

  const locks = bus.lockMode === 'absent'
    ? undefined
    : {
      request: async <T>(
        _name: string,
        optsOrCb: { mode?: string } | ((lock: { name: string }) => Promise<T> | T),
        maybeCb?: (lock: { name: string }) => Promise<T> | T,
      ): Promise<T> => {
        bus.lockRequests += 1;
        if (bus.lockMode === 'security-error') {
          const err = new Error('Locks API denied');
          err.name = 'SecurityError';
          throw err;
        }
        const cb = typeof optsOrCb === 'function' ? optsOrCb : maybeCb!;
        let release!: () => void;
        const gate = new Promise<void>((r) => { release = r; });
        const prev = bus.activeLock;
        bus.activeLock = prev.then(() => gate);
        await prev;
        try {
          return await cb({ name: _name });
        } finally {
          release();
        }
      },
    };
  Object.defineProperty(globalThis, 'navigator', {
    value: locks ? { locks } : {},
    configurable: true,
    writable: true,
  });
}

async function importTab(tabId: string) {
  vi.resetModules();
  installTabEnv(tabId);
  const myTab = tabId;
  vi.doMock('@react-native-async-storage/async-storage', () => ({
    default: {
      getItem: async (k: string) => bus.disk.get(k) ?? null,
      setItem: async (k: string, v: string) => {
        bus.setItemCalls += 1;
        if (bus.setItemDelayMs > 0) await new Promise((r) => setTimeout(r, bus.setItemDelayMs));
        if (bus.failAllWrites) throw makeQuotaError();
        if (bus.failNextWrites > 0) {
          bus.failNextWrites -= 1;
          throw makeQuotaError();
        }
        bus.disk.set(k, v);
        // Dispatch storage event to every OTHER tab, matching the browser Web Storage spec.
        for (const [otherTab, set] of bus.listeners.entries()) {
          if (otherTab === myTab) continue;
          for (const fn of set) fn({ key: k, newValue: v });
        }
      },
    },
  }));
  return import('../store');
}

const makeExpense = (h: Household, amount: number, title: string): ExpenseContent => ({
  payerId: h.youId,
  amount,
  date: '2026-12-28',
  category: 'groceries',
  title,
  split: { mode: 'equal', groupIds: h.groups.map((g) => g.id), weighting: 'group' },
});

beforeEach(() => {
  bus = createBus();
});

afterEach(() => {
  vi.useRealTimers();
  vi.doUnmock('@react-native-async-storage/async-storage');
  Object.defineProperty(globalThis, 'window', { value: origWindow, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: origDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'navigator', { value: origNavigator, configurable: true, writable: true });
});

describe('cross-tab locked RMW storage', () => {
  test('removePerson("Marina") in Tab A + concurrent markSeen in Tab B keeps Marina removed across reload', async () => {
    const tabA = await importTab('tab-a');
    await tabA.hydrate();
    const hid = tabA.createHousehold({ name: 'Casa Sol', currency: 'EUR', youName: 'Ari', others: ['Sam', 'Marina'] });
    await tabA.flushPersistence();

    // Add an expense that only references Ari and Sam's groups (Wait: equal split uses all groups, so use exact split without Marina so Marina remains removable).
    const h0 = tabA.activeHousehold(tabA.getState())!;
    const ari = h0.people.find((p) => p.name === 'Ari')!;
    const sam = h0.people.find((p) => p.name === 'Sam')!;
    const marina = h0.people.find((p) => p.name === 'Marina')!;
    const evId = await tabA.addExpense(h0, {
      payerId: ari.id,
      amount: 2000,
      date: '2026-12-28',
      category: 'groceries',
      title: 'Coffee',
      split: { mode: 'exact', shares: { [ari.groupId]: 1000, [sam.groupId]: 1000 } },
    }, 'Coffee added · €20.00');

    // Open Tab B on the exact same storage (both tabs start with Marina present and evId unseen).
    const tabB = await importTab('tab-b');
    await tabB.hydrate();
    expect(tabB.activeHousehold(tabB.getState())!.people.some((p) => p.name === 'Marina')).toBe(true);

    // Slow down setItem so Tab A removePerson and Tab B markSeen genuinely overlap across the lock.
    bus.setItemDelayMs = 15;
    tabB.markSeen(hid, [evId]);
    tabA.removePerson(hid, marina.id);
    await Promise.all([tabA.flushPersistence(), tabB.flushPersistence()]);

    const tabC = await importTab('tab-c');
    await tabC.hydrate();
    const reloaded = tabC.getState().households.find((x) => x.id === hid)!;
    expect(reloaded.people.some((p) => p.name === 'Marina')).toBe(false);
    expect(reloaded.seen[evId]?.[ari.id]).toBeTypeOf('number');
    expect(tabA.activeHousehold(tabA.getState())!.people.some((p) => p.name === 'Marina')).toBe(false);
    expect(tabB.activeHousehold(tabB.getState())!.people.some((p) => p.name === 'Marina')).toBe(false);
    expect(bus.lockRequests).toBeGreaterThan(0);
  });

  test('archived frozen household + concurrent stale Tab B markSeen preserves frozen flag and blocks €90 save in Tab A', async () => {
    const tabA = await importTab('tab-a');
    await tabA.hydrate();
    const hid = tabA.createHousehold({ name: 'Flat 4B', currency: 'EUR', youName: 'Ari', others: ['Sam'] });
    await tabA.flushPersistence();
    const h0 = tabA.activeHousehold(tabA.getState())!;
    const evId = await tabA.addExpense(h0, makeExpense(h0, 1500, 'Water'), 'Water added · €15.00');

    // Capture a stale pre-archive draft reference in Tab A before archiving arrives.
    const staleDraftHousehold = tabA.activeHousehold(tabA.getState())!;

    // Tab B hydrates while household is still active (non-frozen) and evId is unseen.
    const tabB = await importTab('tab-b');
    await tabB.hydrate();

    // Sync/another tab archives the household on disk (frozen: true) while Tab B's stale Home
    // tab concurrently writes markSeen without yet knowing about the archive flag.
    const diskSnapshot = JSON.parse(bus.disk.get(STORAGE_KEY)!) as { households: Household[] };
    diskSnapshot.households = diskSnapshot.households.map((x) =>
      x.id === hid ? { ...x, sync: { role: 'member', schema: 2, lastSeq: 12, lastTextRev: 1, frozen: true } } : x,
    );
    bus.disk.set(STORAGE_KEY, JSON.stringify(diskSnapshot));

    bus.setItemDelayMs = 10;
    tabB.markSeen(hid, [evId]);
    await tabB.flushPersistence();

    const writesBeforeBlockedSave = bus.setItemCalls;
    await expect(
      tabA.addExpense(staleDraftHousehold, makeExpense(staleDraftHousehold, 9000, 'Electricity'), 'Electricity added · €90.00'),
    ).rejects.toThrow(tabA.FROZEN_HISTORY_MESSAGE);

    // Zero storage write for the blocked €90 save, frozen flag preserved, €90 absent on disk and memory.
    expect(bus.setItemCalls).toBe(writesBeforeBlockedSave);
    const onDisk = JSON.parse(bus.disk.get(STORAGE_KEY)!) as { households: Household[] };
    const diskH = onDisk.households.find((x) => x.id === hid)!;
    expect(diskH.sync?.frozen).toBe(true);
    expect(diskH.seen[evId]?.[h0.youId]).toBeTypeOf('number');
    expect(diskH.events.some((e) => e.kind === 'expenseAdded' && e.content.amount === 9000)).toBe(false);
    expect(tabA.activeHousehold(tabA.getState())!.sync?.frozen).toBe(true);
  });

  test('concurrent two-tab addExpense persists both expenses without losing either', async () => {
    const tabA = await importTab('tab-a');
    await tabA.hydrate();
    const hid = tabA.createHousehold({ name: 'Trip', currency: 'EUR', youName: 'Ari', others: ['Sam'] });
    await tabA.flushPersistence();

    const tabB = await importTab('tab-b');
    await tabB.hydrate();

    const hA = tabA.activeHousehold(tabA.getState())!;
    const hB = tabB.activeHousehold(tabB.getState())!;

    bus.setItemDelayMs = 15;
    const [idA, idB] = await Promise.all([
      tabA.addExpense(hA, makeExpense(hA, 1200, 'Lunch'), 'Lunch added · €12.00'),
      tabB.addExpense(hB, makeExpense(hB, 3400, 'Train'), 'Train added · €34.00'),
    ]);

    const onDisk = JSON.parse(bus.disk.get(STORAGE_KEY)!) as { households: Household[] };
    const diskH = onDisk.households.find((x) => x.id === hid)!;
    expect(diskH.events.map((e) => e.id)).toEqual(expect.arrayContaining([idA, idB]));
  });

  test('QuotaExceededError on Save and on Undo rolls back cleanly and succeeds on immediate retry', async () => {
    const tabA = await importTab('tab-a');
    await tabA.hydrate();
    const hid = tabA.createHousehold({ name: 'Home', currency: 'EUR', youName: 'Ari', others: ['Sam'] });
    await tabA.flushPersistence();
    const h0 = tabA.activeHousehold(tabA.getState())!;

    // 1. QuotaExceededError on Save
    bus.failNextWrites = 1;
    await expect(tabA.addExpense(h0, makeExpense(h0, 2000, 'Groceries'), 'Groceries added · €20.00'))
      .rejects.toBeInstanceOf(tabA.SaveError);
    expect(tabA.activeHousehold(tabA.getState())!.events).toHaveLength(0);
    expect(tabA.getState().recent).toHaveLength(0);
    const afterFailedSave = JSON.parse(bus.disk.get(STORAGE_KEY)!) as { households: Household[] };
    expect(afterFailedSave.households.find((x) => x.id === hid)!.events).toHaveLength(0);

    // Immediate retry after storage recovers succeeds cleanly
    const evId = await tabA.addExpense(tabA.activeHousehold(tabA.getState())!, makeExpense(h0, 2000, 'Groceries'), 'Groceries added · €20.00');
    expect(tabA.activeHousehold(tabA.getState())!.events.map((e) => e.id)).toEqual([evId]);
    expect(tabA.getState().recent.at(-1)?.eventId).toBe(evId);

    // 2. QuotaExceededError on Undo -> rejects with SaveError, keeps event in memory, disk, and recent
    bus.failNextWrites = 1;
    await expect(tabA.undo(evId)).rejects.toBeInstanceOf(tabA.SaveError);
    expect(tabA.activeHousehold(tabA.getState())!.events.map((e) => e.id)).toEqual([evId]);
    expect(tabA.getState().recent.at(-1)?.eventId).toBe(evId);
    const afterFailedUndo = JSON.parse(bus.disk.get(STORAGE_KEY)!) as { households: Household[] };
    expect(afterFailedUndo.households.find((x) => x.id === hid)!.events.map((e) => e.id)).toEqual([evId]);

    // Immediate retry of Undo once storage recovers succeeds durably
    const undone = await tabA.undo(evId);
    expect(undone).toBe(true);
    expect(tabA.activeHousehold(tabA.getState())!.events).toHaveLength(0);
    expect(tabA.getState().recent).toHaveLength(0);
    const afterRetryUndo = JSON.parse(bus.disk.get(STORAGE_KEY)!) as { households: Household[] };
    expect(afterRetryUndo.households.find((x) => x.id === hid)!.events).toHaveLength(0);
  });

  test('undo rejects cleanly with zero storage write when another tab already synced the event', async () => {
    const tabA = await importTab('tab-a');
    await tabA.hydrate();
    const hid = tabA.createHousehold({ name: 'Synced', currency: 'EUR', youName: 'Ari', others: ['Sam'] });
    await tabA.flushPersistence();
    const h0 = tabA.activeHousehold(tabA.getState())!;
    const evId = await tabA.addExpense(h0, makeExpense(h0, 1000, 'Tea'), 'Tea added · €10.00');

    // Simulate another tab syncing the event (assigning seq: 1) directly on disk.
    const diskState = JSON.parse(bus.disk.get(STORAGE_KEY)!) as { households: Household[] };
    const syncedH = diskState.households.find((x) => x.id === hid)!;
    syncedH.events = syncedH.events.map((e) => (e.id === evId ? { ...e, seq: 1 } : e));
    bus.disk.set(STORAGE_KEY, JSON.stringify(diskState));

    const writesBefore = bus.setItemCalls;
    const ok = await tabA.undo(evId);
    expect(ok).toBe(false);
    expect(bus.setItemCalls).toBe(writesBefore);
    expect(tabA.activeHousehold(tabA.getState())!.events.find((e) => e.id === evId)?.seq).toBe(1);
    expect(tabA.getState().recent.some((r) => r.eventId === evId)).toBe(false);
  });

  test('does not deadlock when a subscriber triggers another store mutation and falls back when Web Locks throws SecurityError', async () => {
    bus.lockMode = 'security-error';
    const tabA = await importTab('tab-a');
    await tabA.hydrate();
    const hid = tabA.createHousehold({ name: 'NoDeadlock', currency: 'EUR', youName: 'Ari', others: ['Sam'] });
    await tabA.flushPersistence();

    let triggered = false;
    const unsub = tabA.subscribe(() => {
      const h = tabA.activeHousehold(tabA.getState());
      if (h && h.events.length > 0 && !triggered) {
        triggered = true;
        tabA.markSeen(h.id, h.events.map((e) => e.id));
      }
    });
    const h0 = tabA.activeHousehold(tabA.getState())!;
    const evId = await tabA.addExpense(h0, makeExpense(h0, 500, 'Bread'), 'Bread added · €5.00');
    await tabA.flushPersistence();
    unsub();

    const onDisk = JSON.parse(bus.disk.get(STORAGE_KEY)!) as { households: Household[] };
    const diskH = onDisk.households.find((x) => x.id === hid)!;
    expect(diskH.events.map((e) => e.id)).toEqual([evId]);
    expect(diskH.seen[evId]?.[h0.youId]).toBeTypeOf('number');
  });

  test('preserves account isolation during locked RMW writes', async () => {
    const tabA = await importTab('tab-a');
    await tabA.hydrate();
    tabA.showAccount('acct-a');
    const hid = tabA.createHousehold({ name: 'Shared A', currency: 'EUR', youName: 'Ari', others: ['Sam'] });
    const hA: Household = {
      ...tabA.activeHousehold(tabA.getState())!,
      sync: { accountId: 'acct-a', role: 'owner', schema: 2, lastSeq: 1, lastTextRev: 0 },
    };
    tabA.putHousehold(hA);
    await tabA.flushPersistence();

    // Switch to account B: Shared A is parked and hidden; stale draft for Shared A cannot write to it.
    tabA.showAccount('acct-b');
    await tabA.flushPersistence();
    expect(tabA.getState().households.some((x) => x.id === hid)).toBe(false);
    await expect(tabA.addExpense(hA, makeExpense(hA, 999, 'Leak'), 'Leak')).rejects.toBeInstanceOf(tabA.SaveError);

    // Switch back to account A: Shared A returns untouched without the leaked expense.
    tabA.showAccount('acct-a');
    await tabA.flushPersistence();
    const restored = tabA.getState().households.find((x) => x.id === hid)!;
    expect(restored.events).toHaveLength(0);
  });
});
