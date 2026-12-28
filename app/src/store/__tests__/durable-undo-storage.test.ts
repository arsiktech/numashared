import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ExpenseContent, Household, LedgerEvent } from '@/core/types';
import { adoptPots, type Access, type Backend, type PotSummary } from '@/sync/engine';

const KEY = 'numa-shared/state/v1';
type Gate = { promise: Promise<void>; resolve: () => void };
const mkGate = (): Gate => { let resolve!: () => void; return { promise: new Promise<void>((r) => { resolve = r; }), resolve }; };
const disk = vi.hoisted(() => ({ data: new Map<string, string | undefined>(), getErr: null as Error | null, setErr: null as Error | null, sets: 0, gate: null as Gate | null }));

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => { if (disk.getErr) throw disk.getErr; return disk.data.has(k) ? (disk.data.get(k) as string | null) : null; },
    setItem: async (k: string, v: string) => { disk.sets += 1; if (disk.gate) await disk.gate.promise; if (disk.setErr) throw disk.setErr; disk.data.set(k, v); },
  },
}));

const S = await import('../store');
const quota = () => Object.assign(new Error('QuotaExceededError'), { name: 'QuotaExceededError' });
const cur = () => S.activeHousehold(S.getState())!;
const exp = (h: Household): ExpenseContent => {
  const e = h.events.find((x) => x.kind === 'expenseAdded');
  if (e?.kind !== 'expenseAdded') throw new Error('missing expense');
  return e.content;
};
const onDisk = () => JSON.parse(disk.data.get(KEY) ?? '{}') as { households?: Household[] };
const shared = (h: Household, id: string, accountId: string): Household => ({
  ...h, id, name: `Shared ${id}`, sync: { accountId, role: 'owner', schema: 2, lastSeq: 1, lastTextRev: 0, frozen: false },
});
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const hasDiskEv = (id: string) => onDisk().households!.some((x) => x.events.some((e) => e.id === id));

afterEach(() => { disk.gate?.resolve(); disk.gate = null; });
beforeEach(async () => {
  disk.gate?.resolve(); disk.gate = null; disk.data.clear(); disk.getErr = null; disk.setErr = null; disk.sets = 0;
  S.signOut('erase'); await S.hydrate(); S.showAccount(null); S.loadSample(); await S.flushPersistence();
  disk.sets = 0;
});

describe('1. durable async undo(eventId)', () => {
  test('awaits persistence before confirming removal from disk and recent', async () => {
    const id = await S.addExpense(cur(), exp(cur()), 'Lunch · €18');
    const gate = (disk.gate = mkGate());
    const pending = S.undo(id);
    expect(pending).toBeInstanceOf(Promise);
    let done = false;
    void Promise.resolve(pending).then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    expect(S.getState().recent.some((r) => r.eventId === id)).toBe(true);
    gate.resolve(); disk.gate = null;
    await expect(pending).resolves.toBe(true);
    expect(cur().events.some((e) => e.id === id)).toBe(false);
    expect(S.getState().recent.some((r) => r.eventId === id)).toBe(false);
    expect(hasDiskEv(id)).toBe(false);
  });

  test('rolls back only the failed undo at its exact index and allows retry after quota clears', async () => {
    const c = exp(cur());
    const e1 = await S.addExpense(cur(), c, 'Coffee · €6');
    const e2 = await S.addExpense(cur(), c, 'Groceries · €42');
    const beforeIds = cur().events.map((e) => e.id), e1Idx = beforeIds.indexOf(e1);
    const beforeRecent = S.getState().recent.map((r) => r.eventId);

    disk.setErr = quota();
    await expect(S.undo(e1)).rejects.toBeInstanceOf(S.SaveError);
    expect(cur().events.map((e) => e.id)).toEqual(beforeIds);
    expect(cur().events[e1Idx].id).toBe(e1);
    expect(S.getState().recent.map((r) => r.eventId)).toEqual(beforeRecent);

    disk.setErr = null;
    await expect(S.undo(e1)).resolves.toBe(true);
    expect(cur().events.some((e) => e.id === e1)).toBe(false);
    expect(cur().events.some((e) => e.id === e2)).toBe(true);
    expect(hasDiskEv(e1)).toBe(false);
  });

  test('failed undo rollback preserves concurrent frozen, locked, sync and other-household updates', async () => {
    S.showAccount('A');
    const pot = shared(cur(), 'pot-c', 'A');
    S.putHousehold(pot); S.switchHousehold(pot.id);
    const e1 = await S.addExpense(cur(), exp(pot), 'Dinner · €55');
    const e2 = await S.addExpense(cur(), exp(pot), 'Taxi · €19');
    const e1Idx = cur().events.findIndex((e) => e.id === e1);

    const gate = (disk.gate = mkGate()); disk.setErr = quota();
    const pending = S.undo(e1);
    const live = S.getState().households.find((x) => x.id === pot.id)!;
    S.putHousehold({ ...live, sync: { ...live.sync!, frozen: true, lastSeq: 77 } });
    const otherId = S.createHousehold({ name: 'Trip', currency: 'EUR', youName: 'Ari', others: ['Sam'] });
    S.signOut('lock');

    gate.resolve(); disk.gate = null;
    await expect(pending).rejects.toBeInstanceOf(S.SaveError);
    const s = S.getState(), restored = s.households.find((x) => x.id === pot.id)!;
    expect(s.locked).toBe(true);
    expect(S.activeHousehold(s)).toBeNull();
    expect(s.households.some((x) => x.id === otherId)).toBe(true);
    expect(restored.sync?.frozen).toBe(true);
    expect(restored.sync?.lastSeq).toBe(77);
    expect(restored.events[e1Idx].id).toBe(e1);
    expect(restored.events.filter((e) => e.id === e1)).toHaveLength(1);
    expect(restored.events.some((e) => e.id === e2)).toBe(true);
  });

  test('guards against duplicate concurrent undo(eventId) calls for the same eventId', async () => {
    const id = await S.addExpense(cur(), exp(cur()), 'Snacks · €9');
    disk.sets = 0;
    const gate = (disk.gate = mkGate());
    const a = S.undo(id), b = S.undo(id);
    await expect(b).resolves.toBe(false);
    expect(disk.sets).toBe(1);
    gate.resolve(); disk.gate = null;
    await expect(a).resolves.toBe(true);
    expect(disk.sets).toBe(1);
  });
});

describe('3. corrupt/unreadable storage fail-closed', () => {
  test('treats absent storage (null or undefined) as clean empty state', async () => {
    for (const absent of [null, undefined] as const) {
      disk.data.clear();
      if (absent === undefined) disk.data.set(KEY, undefined);
      await S.hydrate();
      const id = S.createHousehold({ name: 'Fresh', currency: 'EUR', youName: 'Ari', others: ['Sam'] });
      await S.flushPersistence();
      expect(onDisk().households?.some((x) => x.id === id)).toBe(true);
    }
  });

  for (const [label, setup] of [
    ['empty string', () => { disk.data.set(KEY, ''); }],
    ['truncated JSON', () => { disk.data.set(KEY, '{"version":1,"households":['); }],
    ['null JSON literal', () => { disk.data.set(KEY, 'null'); }],
    ['wrong version', () => { disk.data.set(KEY, '{"version":2,"households":[]}'); }],
    ['invalid households shape', () => { disk.data.set(KEY, '{"version":1,"households":"bad"}'); }],
    ['rejected getItem', () => { disk.data.set(KEY, 'raw-unreadable'); disk.getErr = new Error('EIO'); }],
  ] as const) {
    test(`fails closed on ${label}`, async () => {
      disk.data.clear(); disk.getErr = null; setup();
      const raw = disk.data.get(KEY); disk.sets = 0;
      await S.hydrate(); S.loadSample(); S.setPrefs({ hideAmounts: true });
      await wait(200);
      expect(disk.sets).toBe(0);
      expect(disk.data.get(KEY)).toBe(raw);

      const n = cur().events.length;
      await expect(S.addExpense(cur(), exp(cur()), 'Blocked')).rejects.toBeInstanceOf(S.SaveError);
      expect(cur().events).toHaveLength(n);
      expect(S.getState().recent).toHaveLength(0);
      await expect(S.flushPersistence()).rejects.toBeInstanceOf(S.SaveError);
      expect(disk.sets).toBe(0);

      S.signOut('lock');
      await wait(200);
      expect(S.getState().locked).toBe(true);
      expect(S.activeHousehold(S.getState())).toBeNull();
      expect(disk.sets).toBe(0);
      expect(disk.data.get(KEY)).toBe(raw);
    });
  }

  test('clears unreadable guard only on clean hydrate() or explicit signOut(erase)', async () => {
    disk.data.set(KEY, '{corrupt');
    await S.hydrate(); S.loadSample();
    await expect(S.flushPersistence()).rejects.toBeInstanceOf(S.SaveError);
    S.signOut('lock'); S.unlock();
    await expect(S.flushPersistence()).rejects.toBeInstanceOf(S.SaveError);
    expect(disk.sets).toBe(0);

    disk.data.clear(); await S.hydrate(); S.loadSample();
    await expect(S.flushPersistence()).resolves.toBeUndefined();
    expect(disk.sets).toBe(1);

    disk.data.set(KEY, '{corrupt2'); await S.hydrate(); disk.sets = 0;
    S.signOut('erase');
    await expect(S.flushPersistence()).resolves.toBeUndefined();
    expect(disk.sets).toBe(1);
  });
});

describe('4. account-scoped recent Undo labels', () => {
  test('filters parked households out of state.recent on account switch and sign-out', async () => {
    const local = cur();
    const localEv = await S.addExpense(local, exp(local), 'Local coffee · €5');
    S.showAccount('A');
    const potA = shared(local, 'pot-a', 'A');
    S.putHousehold(potA); S.switchHousehold(potA.id);
    const potAEv = await S.addExpense(cur(), exp(potA), 'Secret rent · €900');
    expect(S.getState().recent.map((r) => r.eventId)).toEqual([localEv, potAEv]);

    S.showAccount('B');
    expect(S.getState().recent.map((r) => r.eventId)).toEqual([localEv]);
    expect(S.getState().recent.some((r) => r.label.includes('Secret rent'))).toBe(false);
    await expect(S.undo(potAEv)).resolves.toBe(false);

    S.showAccount('A'); S.switchHousehold(potA.id);
    const potAEv2 = await S.addExpense(cur(), exp(potA), 'Account A dinner · €60');
    S.showAccount(null);
    expect(S.getState().recent.map((r) => r.eventId)).toEqual([localEv]);
    expect(S.getState().recent.some((r) => r.eventId === potAEv2)).toBe(false);
  });
});

describe('origin/main protections under failed writes', () => {
  test('adoptPots() archived frozen stays frozen when writes and undo fail', async () => {
    S.showAccount('A');
    const pot = shared(cur(), 'pot-arch', 'A');
    S.putHousehold(pot); S.switchHousehold(pot.id);
    const evId = await S.addExpense(cur(), exp(pot), 'Before archive');
    const access: Access = { get: (id) => S.getState().households.find((x) => x.id === id), put: S.putHousehold, remove: S.removeHousehold, all: () => S.getState().households };
    const backend: Backend = { query: async () => { throw new Error('unused'); }, mutation: async () => { throw new Error('unused'); } };
    const pots: PotSummary[] = [{ potId: pot.id, memberId: pot.youId, role: 'member', currency: { code: pot.currency, exponent: 2n }, minimumReaderSchemaVersion: 2n, lastSequence: 1n, lastTextRevision: 0n, isArchived: false, membershipStatus: 'archived' }];

    const gate = (disk.gate = mkGate()); disk.setErr = quota();
    const pending = S.undo(evId);
    await adoptPots(backend, access, pots);
    gate.resolve(); disk.gate = null;
    await expect(pending).rejects.toBeInstanceOf(S.SaveError);
    await wait(200);
    expect(cur().sync?.frozen).toBe(true);
    await expect(S.addExpense(cur(), exp(cur()), 'Blocked')).rejects.toThrow(S.FROZEN_HISTORY_MESSAGE);
  });

  test('signOut(lock) stays locked when disk persistence fails', async () => {
    disk.setErr = quota(); S.signOut('lock'); await wait(200);
    expect(S.getState().locked).toBe(true);
    expect(S.activeHousehold(S.getState())).toBeNull();
  });

  test('reviseExpense concurrent-edit parentEventId contest detection survives failed write', async () => {
    const h0 = cur(), ev = h0.events.find((e) => e.kind === 'expenseAdded');
    if (ev?.kind !== 'expenseAdded') throw new Error('missing expense');
    const stale = cur(), peer = h0.people.find((p) => p.id !== h0.youId)!;
    const peerRev: LedgerEvent = {
      id: 'e-peer', at: Date.now() + 10, by: peer.id, kind: 'expenseRevised', recordId: ev.recordId,
      content: { ...ev.content, amount: ev.content.amount + 500 }, reason: 'Peer', basis: { kind: 'parent', parentEventId: ev.id },
    };
    S.putHousehold({ ...stale, events: [...stale.events, peerRev] });

    const mine: ExpenseContent = { ...ev.content, amount: ev.content.amount + 900 };
    disk.setErr = quota();
    await expect(S.reviseExpense(stale, ev.recordId, mine, 'Mine', 'Edited')).rejects.toBeInstanceOf(S.SaveError);
    expect(S.ledgerOf(cur()).byId[ev.recordId].contested).toBeUndefined();

    disk.setErr = null;
    const myId = await S.reviseExpense(stale, ev.recordId, mine, 'Mine', 'Edited');
    const myEv = cur().events.find((e) => e.id === myId);
    expect(myEv?.kind === 'expenseRevised' ? myEv.basis : undefined).toEqual({ kind: 'parent', parentEventId: ev.id });
    expect(S.ledgerOf(cur()).byId[ev.recordId].contested).toEqual([peerRev.id, myId]);
  });
});
