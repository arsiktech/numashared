import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { add, expense, household, settle } from '@/core/__tests__/helpers';
import type { Household } from '@/core/types';
import type { State } from '../store';

const disk = vi.hoisted(() => ({
  raw: '',
  getItem: vi.fn(async () => disk.raw),
  setItem: vi.fn(async (_key: string, value: string) => { disk.raw = value; }),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: disk }));
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, AppState: {} }));
vi.mock('../../sync/auth', () => ({
  currentSession: () => ({ accountId: 'owner' }), post: vi.fn(), readDeletion: vi.fn(), writeDeletion: vi.fn(),
}));
vi.mock('../../sync/config', () => ({
  CONVEX_URL: 'https://sync.invalid', SITE_URL: 'https://site.invalid', PUBLIC_SITE_URL: 'https://public.invalid',
}));
vi.mock('convex/browser', () => ({ ConvexClient: class {
  setAuth() {}
  onUpdate() {}
  async mutation() { throw new Error('offline'); }
} }));

const encoded = (...households: Household[]) => JSON.stringify({ version: 1, households, activeId: households[0]?.id });
const saved = (): State => JSON.parse(disk.raw);
const shared = (): Household => ({
  ...household(), sync: { schema: 2, role: 'owner', lastSeq: 0, lastTextRev: 0 },
});
const request = vi.fn(async (_name: string, work: () => Promise<unknown>) => work());
const denied = new DOMException('Unavailable', 'SecurityError');

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal('document', {});
  vi.stubGlobal('window', { addEventListener() {}, navigator: { locks: { request } } });
  disk.raw = encoded(household());
  disk.setItem.mockReset();
  request.mockClear();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllTimers();
  vi.useRealTimers();
});

async function load() {
  const store = await import('../store');
  await store.hydrate();
  return store;
}

// Hold a real store commit between validation and the storage acknowledgement.
function delayWrite() {
  let resume!: () => void;
  const gate = new Promise<void>((resolve) => { resume = resolve; });
  const started = new Promise<void>((resolve) => {
    disk.setItem.mockImplementationOnce(async (_, value) => {
      resolve();
      await gate;
      disk.raw = value;
    });
  });
  return { started, resume };
}

test('assigning an owner preserves the other tab’s repayment on the same copy', async () => {
  const h = shared();
  disk.raw = encoded(h);
  const store = await load();
  store.showAccount('owner');
  const repayment = settle('payment', 'ys', 'aj', 800);
  disk.raw = encoded({ ...h, events: [repayment] });
  await store.flushPersistence();
  expect(saved().households).toEqual([{ ...h, sync: { ...h.sync, accountId: 'owner' }, events: [repayment] }]);
  expect(request).toHaveBeenCalledOnce();
});

test('sharing a legacy household reads the latest expense before remapping its ids, even offline', async () => {
  const store = await load();
  const { turnOnSync } = await import('../../sync/runtime');
  disk.raw = encoded(household([add('other-tab', expense('mia', 5281))]));
  await expect(turnOnSync('h1')).rejects.toMatchObject({ failure: { code: 'TRANSPORT_UNAVAILABLE' } });
  await store.flushPersistence();
  const [staged] = saved().households;
  expect(saved().households).toHaveLength(1);
  expect(staged.id).not.toBe('h1');
  expect(staged.sync?.accountId).toBe('owner');
  expect(staged.events).toMatchObject([{ kind: 'expenseAdded', content: { amount: 5281 } }]);
  expect(() => store.ledgerOf(staged)).not.toThrow();
});

test('an owner assigned during a native append keeps the acknowledged event after flushing', async () => {
  vi.unstubAllGlobals();
  disk.raw = encoded(shared());
  const store = await load();
  const hold = delayWrite();
  const saving = store.addExpense(store.getState().households[0], expense('ari', 5000), 'Added');
  await hold.started;
  store.showAccount('owner');
  hold.resume();
  const id = await saving;
  await store.flushPersistence();
  expect(store.getState().recent.map((r) => r.eventId)).toEqual([id]);
  expect(saved().households[0].events.map((e) => e.id)).toEqual([id]);
  expect(store.getState().households[0]).toEqual(saved().households[0]);
});

test('parking the new owner during a write never puts the expense in another account’s copy', async () => {
  const h = shared();
  const other = { ...h, sync: { ...h.sync!, accountId: 'other' } };
  disk.raw = JSON.stringify({ ...JSON.parse(encoded(h)), parked: { other: [other] } });
  const store = await load();
  const hold = delayWrite();
  const saving = store.addExpense(h, expense('ari', 5000), 'Added');
  await hold.started;
  store.showAccount('owner');
  store.showAccount('other');
  hold.resume();
  const id = await saving;
  await store.flushPersistence();
  expect(saved().parked?.owner[0].events.map((event) => event.id)).toEqual([id]);
  expect(saved().households).toEqual([other]);
  expect(store.getState().recent).toEqual([]);
});

test('a pending first expense protects the currency, groups and payer without publishing the event', async () => {
  vi.unstubAllGlobals();
  const store = await load();
  const h = store.getState().households[0];
  const hold = delayWrite();
  const saving = store.addExpense(h, expense('mia', 5000), 'Added');
  await hold.started;
  try {
    expect(h.events).toHaveLength(0);
    expect(store.getState().recent).toHaveLength(0);
    store.setCurrency(h.id, 'JPY');
    store.removePerson(h.id, 'mia');
    expect.soft(store.currencyLocked(h)).toBe(true);
    expect.soft(store.canRemovePerson(h, 'mia')).toBe(false);
    expect.soft(() => store.setGroups(h.id, h.groups)).toThrow('Groups are fixed');
  } finally { hold.resume(); }
  await saving;
  await store.flushPersistence();
  const [durable] = saved().households;
  expect(durable.currency).toBe('EUR');
  expect(durable.people).toEqual(h.people);
  expect(store.ledgerOf(durable).balances.m).toBe(3332);
});

test.each(['{broken', '{"version":99,"households":[]}'])('a fresh save replaces unreadable storage %s', async raw => {
  disk.raw = raw;
  const store = await load();
  expect(store.getState().households).toEqual([]);
  store.putHousehold(household());
  const id = await store.addExpense(household(), expense('ari', 800), 'Added');
  expect(saved().households[0].events[0].id).toBe(id);
  expect(await store.undo(id)).toBe(true);
  await store.refreshLocalState();
  expect(saved().households[0].events).toEqual([]);
});

test.each([
  ['missing navigator', undefined],
  ['blocked getter', { get locks() { throw denied; } }],
  ['blocked request', { locks: { request() { throw denied; } } }],
  ['rejected request', { locks: { request: async () => { throw denied; } } }],
] as const)('web storage still works with %s', async (_, navigator) => {
  Object.defineProperty(window, 'navigator', { value: navigator });
  const store = await load();
  const id = await store.addExpense(household(), expense('ari', 800), 'Added');
  await store.refreshLocalState();
  expect(saved().households[0].events[0].id).toBe(id);
  expect(await store.undo(id)).toBe(true);
  await store.flushPersistence();
  expect(saved().households[0].events).toEqual([]);
});

test('a write failure inside a granted lock never executes the operation twice or leaves a currency lock', async () => {
  const store = await load();
  disk.setItem.mockRejectedValueOnce(denied);
  await expect(store.addExpense(household(), expense('ari', 800), 'Added')).rejects.toBeInstanceOf(store.SaveError);
  expect(disk.setItem).toHaveBeenCalledOnce();
  expect(store.currencyLocked(store.getState().households[0])).toBe(false);
  expect(saved().households[0].events).toEqual([]);
});

test('quota failure keeps unsaved changes over another tab’s save and retries when storage recovers', async () => {
  const store = await load();
  const localId = store.createHousehold({ name: 'New home', currency: 'EUR', youName: 'Jo', others: ['Sam'] });
  store.renameHousehold('h1', 'Maple House');
  const person = store.addPerson('h1', 'Noah');
  store.setPrefs({ hideAmounts: true });
  disk.setItem.mockRejectedValueOnce(new DOMException('Full', 'QuotaExceededError'));
  await expect(store.flushPersistence()).rejects.toBeInstanceOf(store.SaveError);
  const other = add('other-tab', expense('ari', 1234));
  disk.raw = encoded(household([other]));
  await store.refreshLocalState();
  expect(store.getState().households.map((h) => h.id)).toEqual(['h1', localId]);
  await vi.advanceTimersByTimeAsync(2000);
  expect(saved().households).toMatchObject([{ name: 'Maple House', events: [other] }, { id: localId }]);
  expect(saved().households[0].people.at(-1)?.id).toBe(person);
  expect(saved().prefs.hideAmounts).toBe(true);
  expect(() => store.ledgerOf(saved().households[0])).not.toThrow();
});

test('a failed background write retries once and stays dirty until a later successful flush', async () => {
  const store = await load();
  store.renameHousehold('h1', 'Maple House');
  const full = new DOMException('Full', 'QuotaExceededError');
  disk.setItem.mockRejectedValueOnce(full).mockRejectedValueOnce(full);
  await vi.advanceTimersByTimeAsync(5000);
  expect(disk.setItem).toHaveBeenCalledTimes(2);
  disk.raw = encoded(household(), { ...household(), id: 'other' });
  await store.flushPersistence();
  expect(saved().households).toMatchObject([{ name: 'Maple House' }, { id: 'other' }]);
});
