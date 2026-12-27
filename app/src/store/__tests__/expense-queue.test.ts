import { expect, test, vi } from 'vitest';
import { expense, household } from '@/core/__tests__/helpers';
import type { Household } from '@/core/types';
import { flush, prepareForSync, type Access, type Backend } from '@/sync/engine';
import type { WireEvent } from '@/sync/wire';

const disk = vi.hoisted(() => ({ setItem: vi.fn(async (_key: string, _value: string) => {}) }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: disk }));
const store = await import('../store');

test('a later successful append never persists a concurrent failed expense', async () => {
  const h = household();
  store.putHousehold(h);
  disk.setItem.mockRejectedValueOnce(new Error('disk full'));
  const failed = store.addExpense(h, expense('ari', 1100), 'First');
  const saved = store.addExpense(h, expense('ari', 2200), 'Second');
  await expect(failed).rejects.toBeInstanceOf(store.SaveError);
  const eventId = await saved;
  const persisted = JSON.parse(disk.setItem.mock.calls.at(-1)![1]) as { households: Household[] };
  expect(persisted.households[0].events.map((event) => event.id)).toEqual([eventId]);
  expect(store.getState().recent.map((entry) => entry.eventId)).toEqual([eventId]);
});

test('a slow lost reply and restart retry the same expense only after the Undo window', async () => {
  const now = Date.now();
  const local = household([{
    kind: 'expenseAdded', id: 'event', recordId: 'bill', content: expense('ari', 5281),
    by: 'ari', at: now,
  }]);
  let h: Household = { ...prepareForSync(local, now), sync: { schema: 2, role: 'owner', lastSeq: 0, lastTextRev: 0 } };
  const access: Access = { get: () => h, all: () => [h], put: (next) => { h = next; }, remove: vi.fn() };
  const requests: WireEvent[] = [];
  let loseReply!: () => void;
  const delayed = new Promise<void>((resolve) => { loseReply = resolve; });
  const backend: Backend = {
    query: vi.fn(),
    mutation: async <T,>(_name: string, args: Record<string, unknown>) => {
      const [event] = args.events as WireEvent[];
      requests.push(event);
      if (requests.length === 1) {
        await delayed;
        throw new Error('lost response');
      }
      return { events: [{ eventId: event.eventId, sequence: 1n }] } as T;
    },
  };
  expect(await flush(backend, access, h.id, () => now + 7999)).toBe('waiting');
  expect(requests).toHaveLength(0);
  const sending = flush(backend, access, h.id, () => now + 8000);
  expect(h.events[0].seq).toBeUndefined();
  expect(requests).toHaveLength(1);
  loseReply();
  expect(await sending).toBe('retry');
  h = JSON.parse(JSON.stringify(h)) as Household;
  expect(await flush(backend, access, h.id, () => now + 9000)).toBe('done');
  expect(await flush(backend, access, h.id, () => now + 10000)).toBe('done');
  expect(requests).toHaveLength(2);
  expect(requests[1]).toEqual(requests[0]);
  expect(h.events).toHaveLength(1);
  expect(h.events[0]).toMatchObject({ id: requests[0].eventId, seq: 1 });
});

test('a late tab refresh before dispatch prevents sending an undone entry', async () => {
  let h: Household = {
    ...household([{ kind: 'expenseAdded', id: 'late', recordId: 'bill', content: expense('ari', 500), by: 'ari', at: 1 }]),
    sync: { schema: 2, role: 'owner', lastSeq: 0, lastTextRev: 0 },
  };
  const access: Access = {
    get: () => h, all: () => [h], put: vi.fn(), remove: vi.fn(),
    beforeDispatch: async () => { h = { ...h, events: [] }; },
  };
  const backend: Backend = { query: vi.fn(), mutation: vi.fn() };
  expect(await flush(backend, access, h.id)).toBe('done');
  expect(backend.mutation).not.toHaveBeenCalled();
});
