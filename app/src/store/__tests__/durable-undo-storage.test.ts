import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ExpenseContent, Household, LedgerEvent } from '@/core/types';
import { adoptPots, flush, pull, type Access, type Backend, type PotSummary } from '@/sync/engine';
import { toWire } from '@/sync/mapping';

const KEY = 'numa-shared/state/v1';
type Gate = { promise: Promise<void>; entered: Promise<void>; resolve: () => void };
const mkGate = (): Gate => {
  let resolve!: () => void, mark!: () => void;
  const entered = new Promise<void>((r) => { mark = r; });
  const promise = new Promise<void>((r) => { resolve = r; });
  return Object.assign({ promise, entered, resolve }, { _mark: mark });
};
const disk = vi.hoisted(() => ({
  data: new Map<string, string | undefined>(),
  getErr: null as Error | null,
  setErr: null as Error | null,
  reads: [] as (() => Promise<string | null> | string | null)[],
  writes: [] as (() => Promise<void> | void)[],
  sets: 0,
  gate: null as (Gate & { _mark?: () => void }) | null,
}));

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => {
      if (disk.reads.length) return disk.reads.shift()!();
      if (disk.getErr) throw disk.getErr;
      return disk.data.has(k) ? (disk.data.get(k) as string | null) : null;
    },
    setItem: async (k: string, v: string) => {
      disk.sets += 1;
      if (disk.gate) { disk.gate._mark?.(); await disk.gate.promise; }
      if (disk.writes.length) await disk.writes.shift()!();
      if (disk.setErr) throw disk.setErr;
      disk.data.set(k, v);
    },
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

afterEach(() => { disk.gate?.resolve(); disk.gate = null; disk.reads.length = 0; disk.writes.length = 0; });
beforeEach(async () => {
  disk.gate?.resolve(); disk.gate = null; disk.reads.length = 0; disk.writes.length = 0;
  disk.data.clear(); disk.getErr = null; disk.setErr = null; disk.sets = 0;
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
    ['prefs null', () => { disk.data.set(KEY, '{"version":1,"households":[],"prefs":null}'); }],
    ['parked array', () => { disk.data.set(KEY, '{"version":1,"households":[],"parked":[]}'); }],
    ['parked bad entry', () => { disk.data.set(KEY, '{"version":1,"households":[],"parked":{"A":42}}'); }],
    ['bad activeId', () => { disk.data.set(KEY, '{"version":1,"households":[],"activeId":42}'); }],
    ['null household', () => { disk.data.set(KEY, '{"version":1,"households":[null]}'); }],
    ['bad household events', () => { disk.data.set(KEY, '{"version":1,"households":[{"id":"h","events":"bad"}],"activeId":"h"}'); }],
  ] as const) {
    test(`fails closed on ${label}`, async () => {
      disk.data.clear(); disk.getErr = null; setup();
      const raw = disk.data.get(KEY); disk.sets = 0;
      await S.hydrate();
      expect(() => S.getState().prefs.appearance).not.toThrow();
      S.loadSample(); S.setPrefs({ hideAmounts: true });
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

describe('R1 P1-1..P1-8 concurrency, isolation, redaction, lock and storage-race regressions', () => {
  const mkAccess = (): Access => ({
    get: (id) => S.getState().households.find((x) => x.id === id),
    put: S.putHousehold, remove: S.removeHousehold, all: () => S.getState().households,
  });
  const sharedPot = (id: string, acct: string): Household => {
    const base = cur();
    return {
      ...base, id, name: `Pot ${id}`, youId: acct === 'A' ? 'ari' : 'sam',
      people: base.people.map((p) => ({ ...p, unitId: `unit-${p.id}` })),
      groups: base.groups.map((g) => ({ ...g, serverGroupId: `grp-${g.id}` })),
      events: base.events.map((e, i) => ({ ...e, seq: i + 1 })),
      sync: { accountId: acct, role: 'member', schema: 2, lastSeq: base.events.length, lastTextRev: 0, frozen: false },
    };
  };

  test('P1-1: same-pot account switch, failed Undo across switch, and late append never cross-leak', async () => {
    const potB = sharedPot('P', 'B'), potA = sharedPot('P', 'A');
    S.showAccount('B'); S.putHousehold(potB);
    S.showAccount('A'); S.putHousehold(potA); S.switchHousehold('P');
    const e1 = await S.addExpense(cur(), { ...exp(potA), title: 'A-secret' }, 'A-secret');

    // Failed Undo across A -> B leaves event ONLY on A's parked copy and drops label from B.
    const g1 = (disk.gate = mkGate()); disk.setErr = quota();
    const pUndo = S.undo(e1);
    await g1.entered;
    S.showAccount('B');
    g1.resolve(); disk.gate = null;
    await expect(pUndo).rejects.toBeInstanceOf(S.SaveError);
    expect(S.getState().recent).toEqual([]);
    expect(S.getState().households.find((x) => x.id === 'P')?.events.some((e) => e.id === e1)).toBe(false);
    expect(S.getState().parked?.A?.find((x) => x.id === 'P')?.events.some((e) => e.id === e1)).toBe(true);
    await expect(S.undo(e1)).resolves.toBe(false);

    // Late successful append after switching A -> B lands in A's parked copy with zero label leak.
    disk.setErr = null;
    S.showAccount('A'); S.switchHousehold('P');
    const g2 = (disk.gate = mkGate());
    const pAdd = S.addExpense(cur(), { ...exp(potA), title: 'A-late' }, 'A-late');
    await g2.entered;
    S.showAccount('B');
    g2.resolve(); disk.gate = null;
    const lateId = await pAdd;
    expect(S.getState().recent).toEqual([]);
    expect(S.getState().households.find((x) => x.id === 'P')?.events.some((e) => e.id === lateId)).toBe(false);
    expect(S.getState().parked?.A?.find((x) => x.id === 'P')?.events.some((e) => e.id === lateId)).toBe(true);
  });

  test('P1-2: title redaction pulled while Undo fails stays redacted on disk and wire', async () => {
    S.showAccount('A'); S.putHousehold(sharedPot('P', 'A')); S.switchHousehold('P');
    const h = cur(), src = h.events.find((e) => e.id === 'e-electricity');
    if (src?.kind !== 'expenseAdded') throw new Error('missing electricity');
    const revId = await S.reviseExpense(h, src.recordId, { ...src.content, amount: 9800 }, 'edit', 'Revised');

    const g = (disk.gate = mkGate()); disk.setErr = quota();
    const pending = S.undo(revId);
    await g.entered;
    const server: Backend = {
      query: async (name, args) => {
        if (name === 'events:listEvents') return { events: [], hasMore: false, nextAfterSequence: BigInt(h.sync!.lastSeq) } as never;
        if (name === 'members:listRoster') return [] as never;
        if (name === 'events:listTextChangesWithSkippedRevisions') {
          const after = (args as { afterRevision: bigint }).afterRevision;
          return { changes: after === 0n ? [{ eventId: src.id, field: 'title', revision: 1n }] : [], skippedRevisions: [], hasMore: false, nextAfterRevision: 1n } as never;
        }
        throw new Error(name);
      },
      mutation: async () => { throw new Error('unused'); },
    };
    await pull(server, mkAccess(), 'P');
    g.resolve(); disk.gate = null;
    await expect(pending).rejects.toBeInstanceOf(S.SaveError);
    disk.setErr = null;
    await S.flushPersistence();

    const wireTitles: string[] = [];
    await flush({
      query: async () => [] as never,
      mutation: async (_n, args) => {
        for (const ev of (args as { events: { authoredText: { field: string; value: string }[] }[] }).events) {
          for (const t of ev.authoredText) if (t.field === 'title') wireTitles.push(t.value);
        }
        return { events: [{ sequence: 18n }] } as never;
      },
    }, mkAccess(), 'P', () => Date.now() + 9000);
    const rev = cur().events.find((e) => e.id === revId);
    expect(rev?.kind === 'expenseRevised' ? rev.content.title : 'bad').toBeUndefined();
    expect(wireTitles).not.toContain('Electricity');
  });

  test('P1-3: queued later write cannot commit rejected Undo or rejected addExpense', async () => {
    const e1 = await S.addExpense(cur(), exp(cur()), 'One');
    const e2 = await S.addExpense(cur(), exp(cur()), 'Two');
    const g1 = (disk.gate = mkGate());
    disk.writes.push(() => { throw quota(); });
    const failedUndo = S.undo(e2);
    await g1.entered;
    const nextOp = S.addExpense(cur(), exp(cur()), 'Three');
    S.setPrefs({ hideAmounts: true });
    g1.resolve(); disk.gate = null;
    await expect(failedUndo).rejects.toBeInstanceOf(S.SaveError);
    const e3 = await nextOp;
    await S.hydrate();
    expect(cur().events.some((e) => e.id === e2)).toBe(true);
    expect(cur().events.some((e) => e.id === e3)).toBe(true);

    // Reverse: rejected addExpense followed by successful Undo never persists rejected expense.
    const e4 = await S.addExpense(cur(), exp(cur()), 'Four');
    const g2 = (disk.gate = mkGate());
    disk.writes.push(() => { throw quota(); });
    const failedAdd = S.addExpense(cur(), { ...exp(cur()), title: 'Ghost' }, 'Ghost');
    await g2.entered;
    const okUndo = S.undo(e4);
    g2.resolve(); disk.gate = null;
    await expect(failedAdd).rejects.toBeInstanceOf(S.SaveError);
    await expect(okUndo).resolves.toBe(true);
    await S.hydrate();
    expect(cur().events.some((e) => e.kind === 'expenseAdded' && e.content.title === 'Ghost')).toBe(false);
    expect(cur().events.some((e) => e.id === e4)).toBe(false);
  });

  test('P1-4 & P1-5: pending Undo preserves ledger validity, contested peer-first order, and parallel order', async () => {
    // P1-4a: revise while Undo of void is pending -> LedgerError prevented when Undo fails.
    const orig = cur().events.find((e) => e.id === 'e-electricity');
    if (orig?.kind !== 'expenseAdded') throw new Error('missing electricity');
    const voidId = await S.voidRecord(cur(), orig.recordId, 'dup', 'Voided');
    const g1 = (disk.gate = mkGate());
    disk.writes.push(() => { throw quota(); });
    const pVoid = S.undo(voidId);
    await g1.entered;
    const pRev = S.reviseExpense(cur(), orig.recordId, { ...orig.content, amount: 600 }, 'edit', 'Edited');
    g1.resolve(); disk.gate = null;
    await expect(pVoid).rejects.toBeInstanceOf(S.SaveError);
    await expect(pRev).rejects.toThrow();
    expect(() => S.ledgerOf(cur())).not.toThrow();

    // P1-4b: parallel Undo of revision + parent when revision fails cannot orphan edit.
    const baseId = await S.addExpense(cur(), exp(cur()), 'Base');
    const baseEv = cur().events.find((e) => e.id === baseId)!;
    const editId = await S.reviseExpense(cur(), baseEv.recordId, { ...exp(cur()), amount: 700 }, 'edit', 'Edit');
    const g2 = (disk.gate = mkGate());
    disk.writes.push(() => { throw quota(); });
    const pEdit = S.undo(editId);
    await g2.entered;
    const pParent = S.undo(baseId);
    g2.resolve(); disk.gate = null;
    await expect(pEdit).rejects.toBeInstanceOf(S.SaveError);
    await expect(pParent).resolves.toBe(false);
    expect(() => S.ledgerOf(cur())).not.toThrow();

    // P1-5a: parallel failed Undos preserve exact order in memory, disk and recent.
    const x1 = await S.addExpense(cur(), { ...exp(cur()), title: 'First' }, 'First');
    const x2 = await S.addExpense(cur(), { ...exp(cur()), title: 'Second' }, 'Second');
    const g3 = (disk.gate = mkGate());
    disk.writes.push(() => { throw quota(); }, () => { throw quota(); });
    const px1 = S.undo(x1);
    await g3.entered;
    const px2 = S.undo(x2);
    g3.resolve(); disk.gate = null;
    await expect(px1).rejects.toBeInstanceOf(S.SaveError);
    await expect(px2).rejects.toBeInstanceOf(S.SaveError);
    expect(cur().events.filter((e) => e.id === x1 || e.id === x2).map((e) => e.id)).toEqual([x1, x2]);

    // P1-5b: peer revision pulled during failed Undo keeps ['peer','mine'] order & counted amount.
    S.loadSample();
    S.showAccount('A'); S.putHousehold(sharedPot('P', 'A')); S.switchHousehold('P');
    const pot = cur(), src = pot.events.find((e) => e.id === 'e-electricity');
    if (src?.kind !== 'expenseAdded') throw new Error('missing electricity');
    const myRevId = await S.reviseExpense(pot, src.recordId, { ...src.content, amount: 11100 }, 'Mine', 'Edited');
    const myEv = cur().events.find((e) => e.id === myRevId)!;
    const wire = toWire(pot, 'P', 2, { ...myEv, id: 'peer', by: 'alex', content: { ...src.content, amount: 33300 } } as LedgerEvent);
    const g4 = (disk.gate = mkGate()); disk.setErr = quota();
    const pContest = S.undo(myRevId);
    await g4.entered;
    await pull({
      query: async (name) => {
        if (name === 'events:listEvents') return { events: [{ event: { ...wire, authoredText: [] }, textStates: [], serverSequence: 10n, recordedAtMillis: Date.now() }], hasMore: false, nextAfterSequence: 10n } as never;
        if (name === 'members:listRoster') return [] as never;
        return { changes: [], skippedRevisions: [], hasMore: false, nextAfterRevision: 0n } as never;
      },
      mutation: async () => { throw new Error('unused'); },
    }, mkAccess(), 'P');
    g4.resolve(); disk.gate = null;
    await expect(pContest).rejects.toBeInstanceOf(S.SaveError);
    disk.setErr = null;
    const rec = S.ledgerOf(cur()).byId[src.recordId];
    expect(rec.contested).toEqual(['peer', myRevId]);
    expect(rec.expense?.amount).toBe(11100);
  });

  test('P1-6: pending Undo on sole expense keeps currency and group locks active', async () => {
    const h0 = cur();
    S.putHousehold({ ...h0, people: h0.people.map((p) => ({ ...p, unitId: `u-${p.id}` })), events: [] });
    const soleId = await S.addExpense(cur(), { ...exp(h0), amount: 10000 }, 'EUR 100');
    const g = (disk.gate = mkGate()); disk.setErr = quota();
    const pending = S.undo(soleId);
    await g.entered;
    expect(S.currencyLocked(cur())).toBe(true);
    S.setCurrency(h0.id, 'JPY');
    expect(() => S.setGroups(h0.id, cur().people.map((p) => ({ memberIds: [p.id] })))).toThrow();
    g.resolve(); disk.gate = null;
    await expect(pending).rejects.toBeInstanceOf(S.SaveError);
    disk.setErr = null;
    expect(cur().currency).toBe('EUR');
    expect(() => S.ledgerOf(cur())).not.toThrow();
  });

  test('P1-7 & P1-8: lock survives failed hydrate, queued writes respect unreadable latch, stale reads ignored', async () => {
    // P1-7: lock clears recent & survives EIO hydrate followed by clean hydrate.
    const id = await S.addExpense(cur(), exp(cur()), 'Private');
    S.signOut('lock');
    expect(S.getState().recent).toEqual([]);
    await expect(S.undo(id)).resolves.toBe(false);
    disk.reads.push(() => { throw new Error('EIO'); });
    await S.hydrate();
    expect(S.getState().locked).toBe(true);
    await wait(200);
    await S.hydrate();
    expect(S.getState().locked).toBe(true);
    expect(S.activeHousehold(S.getState())).toBeNull();

    // P1-8a: queued write behind held write never calls setItem after hydrate latches unreadable.
    S.unlock();
    const g = (disk.gate = mkGate()); disk.setErr = quota();
    const pre = S.flushPersistence().catch((e) => e);
    await g.entered;
    const queued = S.flushPersistence();
    disk.data.set(KEY, '{broken');
    await S.hydrate();
    const countAtLatch = disk.sets;
    g.resolve(); disk.gate = null;
    await pre;
    disk.setErr = null;
    await expect(queued).rejects.toBeInstanceOf(S.SaveError);
    expect(disk.sets).toBe(countAtLatch);
    expect(disk.data.get(KEY)).toBe('{broken');

    // P1-8b: delayed older clean read cannot clear newer corrupt latch or resurrect erase.
    disk.data.clear(); S.signOut('erase'); await S.hydrate(); S.loadSample();
    const savedId = await S.addExpense(cur(), exp(cur()), 'Saved');
    const cleanSnapshot = disk.data.get(KEY)!;
    let resolveOld!: (v: string | null) => void;
    disk.reads.push(() => new Promise<string | null>((r) => { resolveOld = r; }));
    const oldHydrate = S.hydrate();
    disk.data.set(KEY, '{bad');
    await S.hydrate();
    resolveOld(cleanSnapshot);
    await oldHydrate;
    await expect(S.flushPersistence()).rejects.toBeInstanceOf(S.SaveError);
    expect(disk.data.get(KEY)).toBe('{bad');

    // Stale read after signOut('erase') cannot resurrect erased records.
    disk.data.set(KEY, cleanSnapshot); await S.hydrate();
    let resolveEraseOld!: (v: string | null) => void;
    disk.reads.push(() => new Promise<string | null>((r) => { resolveEraseOld = r; }));
    const oldHydrate2 = S.hydrate();
    S.signOut('erase');
    await S.flushPersistence();
    resolveEraseOld(cleanSnapshot);
    await oldHydrate2;
    expect(S.getState().households.some((x) => x.events.some((e) => e.id === savedId))).toBe(false);
  });
});
