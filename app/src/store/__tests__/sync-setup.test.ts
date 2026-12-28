import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { expense } from '@/core/__tests__/helpers';
import type { PotSummary } from '@/sync/engine';
import type { State } from '../store';

type Promotion = { events: { eventId: string; payload: { kind: string; memberId?: string } }[] };
const disk = vi.hoisted(() => ({
  raw: '',
  getItem: vi.fn(async () => disk.raw),
  setItem: vi.fn(async (_key: string, value: string) => { disk.raw = value; }),
}));
const server = vi.hoisted(() => ({
  connect: vi.fn(),
  update: undefined as ((pots: PotSummary[]) => void) | undefined,
  promote: vi.fn(async ({ events }: Promotion) => ({
    events: events.map(({ eventId }, i) => ({ eventId, sequence: BigInt(i + 1) })),
  })),
}));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: disk }));
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, AppState: { addEventListener() {} } }));
vi.mock('../../sync/auth', () => ({
  currentSession: () => ({ accountId: 'owner' }), loadSession: async () => {}, subscribeSession() {},
  post: vi.fn(), readDeletion: vi.fn(), writeDeletion: vi.fn(),
}));
vi.mock('../../sync/config', () => ({
  CONVEX_URL: 'https://sync.invalid', SITE_URL: 'https://site.invalid', PUBLIC_SITE_URL: 'https://public.invalid',
}));
vi.mock('../../sync/contract', async (original) => ({
  ...await original<typeof import('../../sync/contract')>(), refreshContract: async () => {},
}));
vi.mock('convex/browser', () => ({ ConvexClient: class {
  constructor() { server.connect(); }
  setAuth() {}
  onUpdate(_ref: unknown, _args: unknown, callback: (pots: PotSummary[]) => void) { server.update = callback; }
  async query() { return []; }
  async mutation(ref: Record<symbol, string>, args: Promotion) {
    if (ref[Symbol.for('functionName')] === 'pots:promoteLocalPot') return server.promote(args);
  }
} }));

const saved = (): State => JSON.parse(disk.raw);
const full = new DOMException('Full', 'QuotaExceededError');

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  vi.stubGlobal('document', {});
  vi.stubGlobal('window', { addEventListener() {}, navigator: { locks: {
    request: (_name: string, work: () => Promise<unknown>) => work(),
  } } });
  disk.raw = JSON.stringify({ version: 1, households: [] });
  disk.setItem.mockReset();
  server.connect.mockClear();
  server.promote.mockReset();
  server.update = undefined;
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllTimers();
  vi.useRealTimers();
});

async function home() {
  const store = await import('../store');
  const runtime = await import('../../sync/runtime');
  await store.hydrate();
  const id = store.createHousehold({ name: 'Home', currency: 'EUR', youName: 'Ari', others: ['Sam'] });
  await store.flushPersistence();
  disk.setItem.mockClear();
  return { store, runtime, id };
}

test.each(['archived', 'active'] as const)('a concurrent seen mark respects %s membership on a stale draft', async (membershipStatus) => {
  const { store, runtime, id } = await home();
  const h = store.getState().households[0];
  const content = expense(h.youId, 392, { mode: 'equal', groupIds: h.groups.map(g => g.id), weighting: 'group' });
  const first = await store.addExpense(h, content, 'First');
  store.putHousehold({
    ...h, events: store.getState().households[0].events.map(e => ({ ...e, seq: 1 })),
    sync: { accountId: 'owner', role: 'member', schema: 2, lastSeq: 1, lastTextRev: 0 },
  });
  await store.flushPersistence();
  runtime.startSyncRuntime();
  await vi.advanceTimersByTimeAsync(0);
  const draft = store.getState().households[0];
  vi.resetModules();
  const other = await import('../store');
  await other.hydrate();
  server.update!([{
    potId: id, memberId: h.youId, role: 'member', membershipStatus, isArchived: false,
    lastSequence: 1n, lastTextRevision: 0n, minimumReaderSchemaVersion: 2n, currency: { code: 'EUR', exponent: 2n },
  }]);
  await runtime.requestSync();
  const archived = membershipStatus === 'archived';
  expect(!!store.getState().households[0].sync?.frozen).toBe(archived);
  other.markSeen(id, [first]);
  await other.flushPersistence();
  const write = store.addExpense(draft, { ...content, amount: 9000 }, 'Later');
  if (archived) await expect.soft(write).rejects.toThrow(store.FROZEN_HISTORY_MESSAGE);
  else await expect(write).resolves.toBeTruthy();
  await store.flushPersistence();
  const [durable] = saved().households;
  expect(durable.seen[first][h.youId]).toBeDefined();
  expect.soft(!!durable.sync?.frozen).toBe(archived);
  expect(durable.events.map(e => e.kind === 'expenseAdded' && e.content.amount)).toEqual(archived ? [392] : [392, 9000]);
});

test.each(['remove', 'add'])('a failed setup cannot promote after restart when a concurrent %s cannot be persisted', async (edit) => {
  vi.unstubAllGlobals(); // Native AsyncStorage, with no browser lock or storage events.
  const { store, runtime, id } = await home();
  const h = store.getState().households[0];
  const entry = await store.addExpense(h, expense(h.youId, 1945, {
    mode: 'equal', groupIds: h.groups.map(g => g.id), weighting: 'group',
  }), 'Groceries');
  await vi.advanceTimersByTimeAsync(8100);
  const third = store.addPerson(id, 'Jo')!;
  await store.flushPersistence();
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  disk.setItem.mockImplementationOnce(async (_, value) => {
    await gate;
    disk.raw = value;
  }).mockRejectedValue(full);
  const sharing = runtime.turnOnSync(id);
  await vi.advanceTimersByTimeAsync(0);
  if (edit === 'remove') store.removePerson(id, third);
  else store.addPerson(id, 'Noah');
  release();
  await expect(sharing).rejects.toBeInstanceOf(store.SaveError);
  await vi.advanceTimersByTimeAsync(2000);
  expect(store.getState().households[0].people).toHaveLength(edit === 'remove' ? 2 : 4);
  expect(store.getState().households[0].sync).toBeUndefined();
  expect.soft(saved().households[0].sync).toBeUndefined();
  expect(server.connect).not.toHaveBeenCalled();

  const restartTime = Date.now();
  vi.clearAllTimers();
  vi.setSystemTime(restartTime);
  vi.resetModules();
  disk.setItem.mockReset();
  const restarted = await import('../store');
  const live = await import('../../sync/runtime');
  await restarted.hydrate();
  live.startSyncRuntime();
  await vi.advanceTimersByTimeAsync(0);
  server.update!([]);
  await live.requestSync();
  expect(server.promote).not.toHaveBeenCalled();
  expect(restarted.getState().households[0].events).toMatchObject([{ id: entry, content: { amount: 1945 } }]);
  await live.turnOnSync(id);
  expect(server.promote).toHaveBeenCalledOnce();
  expect(server.promote.mock.calls[0][0].events.filter(e => e.eventId === entry)).toHaveLength(1);
});

test('the final setup write guards its roster and a quota failure releases it for retry', async () => {
  vi.unstubAllGlobals();
  const { store, runtime, id } = await home();
  const third = store.addPerson(id, 'Jo')!;
  await store.flushPersistence();
  let fail!: () => void;
  disk.setItem.mockImplementation(async (_, value) => {
    if (JSON.parse(value).households[0].sync?.setup) {
      await new Promise<void>((_, reject) => { fail = () => reject(full); });
    }
    disk.raw = value;
  });
  const sharing = runtime.turnOnSync(id);
  await vi.advanceTimersByTimeAsync(0);
  expect(typeof fail).toBe('function');
  expect.soft(() => store.removePerson(id, third)).toThrow(store.SaveError);
  expect.soft(() => store.addPerson(id, 'Noah')).toThrow(store.SaveError);
  fail();
  await expect(sharing).rejects.toBeInstanceOf(store.SaveError);
  expect(saved().households[0].sync).toBeUndefined();
  expect(server.promote).not.toHaveBeenCalled();
  disk.setItem.mockReset();
  store.removePerson(id, third);
  const noah = store.addPerson(id, 'Noah');
  await runtime.turnOnSync(id);
  const members = server.promote.mock.calls[0][0].events.filter(e => e.payload.kind === 'memberAdded');
  expect(members.map(e => e.payload.memberId)).toEqual(saved().households[0].people.map(p => p.id));
  expect(members.at(-1)?.payload.memberId).toBe(noah);
  expect(members.some(e => e.payload.memberId === third)).toBe(false);
});

test('retry after a quota failure stages the latest roster and promotes each member exactly once', async () => {
  const { store, runtime, id } = await home();
  vi.resetModules();
  const other = await import('../store');
  await other.hydrate();
  disk.setItem.mockRejectedValueOnce(full);
  await expect(runtime.turnOnSync(id)).rejects.toBeInstanceOf(store.SaveError);
  const noah = other.addPerson(id, 'Noah');
  expect(noah).toBeTruthy();
  await other.flushPersistence();
  await store.refreshLocalState();
  await store.flushPersistence();
  expect.soft(saved().households[0].sync).toBeUndefined();
  await runtime.turnOnSync(id);
  await runtime.requestSync();
  expect(server.promote).toHaveBeenCalledOnce();
  const members = server.promote.mock.calls[0][0].events.filter((e) => e.payload.kind === 'memberAdded');
  expect(members.map((e) => e.payload.memberId)).toEqual(saved().households[0].people.map((p) => p.id));
  expect(members.find((e) => e.payload.memberId === noah)?.eventId).toBeTruthy();
  expect(new Set(members.map((e) => e.eventId)).size).toBe(3);
  await store.flushPersistence();
  expect(saved().households[0].sync?.setup).toBeUndefined();
});

test('failed setup cannot publish, connect, schedule a write or promote on a sync wake-up', async () => {
  const { store, runtime, id } = await home();
  const original = disk.raw;
  const published = vi.fn();
  store.subscribe(() => { if (store.getState().households[0].sync) published(); });
  disk.setItem.mockRejectedValueOnce(full);
  await expect(runtime.turnOnSync(id)).rejects.toBeInstanceOf(store.SaveError);
  expect.soft(published).not.toHaveBeenCalled();
  expect.soft(server.connect).not.toHaveBeenCalled();
  expect.soft(store.getState().households[0].sync).toBeUndefined();
  await vi.advanceTimersByTimeAsync(2000);
  server.update?.([]);
  await runtime.requestSync();
  expect.soft(server.promote).not.toHaveBeenCalled();
  expect.soft(disk.setItem).toHaveBeenCalledOnce();
  expect(disk.raw).toBe(original);
});

test('an existing subscription cannot promote an in-flight write, and a pending local rename survives failure', async () => {
  const { store, runtime, id } = await home();
  runtime.startSyncRuntime();
  await vi.advanceTimersByTimeAsync(0);
  expect(server.update).toBeDefined();
  store.renameHousehold(id, 'Pine House');
  disk.setItem.mockImplementationOnce(async () => {
    server.update!([]);
    await runtime.requestSync();
    throw full;
  });
  await expect(runtime.turnOnSync(id)).rejects.toBeInstanceOf(store.SaveError);
  server.update!([]);
  await runtime.requestSync();
  await vi.advanceTimersByTimeAsync(2000);
  expect(server.promote).not.toHaveBeenCalled();
  expect(saved().households[0].name).toBe('Pine House');
  expect(saved().households[0].sync).toBeUndefined();
});

test('a same-device roster edit during storage invalidates setup without dropping the new person', async () => {
  const { store, runtime, id } = await home();
  disk.setItem.mockImplementationOnce(async (_, value) => {
    store.addPerson(id, 'Noah');
    disk.raw = value;
  });
  await expect(runtime.turnOnSync(id)).rejects.toBeInstanceOf(store.SaveError);
  expect(server.connect).not.toHaveBeenCalled();
  expect(saved().households[0].sync).toBeUndefined();
  expect(saved().households[0].people.map((p) => p.name)).toEqual(['Ari', 'Sam', 'Noah']);
});

test('a subscription update and another tap during promotion share the committed setup', async () => {
  const { runtime, id } = await home();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  server.promote.mockImplementationOnce(async ({ events }) => {
    await wait;
    return { events: events.map(({ eventId }, i) => ({ eventId, sequence: BigInt(i + 1) })) };
  });
  const first = runtime.turnOnSync(id);
  await vi.advanceTimersByTimeAsync(0);
  expect(saved().households[0].sync?.setup).toBeDefined();
  server.update!([]);
  const second = runtime.turnOnSync(id);
  await vi.advanceTimersByTimeAsync(0);
  release();
  await Promise.all([first, second, runtime.requestSync()]);
  expect(server.promote).toHaveBeenCalledOnce();
});
