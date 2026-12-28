import { expect, test } from 'vitest';
import { add, expense, household } from '@/core/__tests__/helpers';
import type { Household } from '@/core/types';
import { prepareForSync, prepareSyncSetup } from '@/sync/engine';
import type { State } from '../store';
import { rebasePending } from '../tabs';

const state = (...households: Household[]): State => ({
  version: 1, households, activeId: households[0]?.id ?? null, recent: [], locked: false,
  prefs: { appearance: 'light', hideAmounts: false, notifications: false },
});

test('a pending seen mark cannot undo another tab’s save or resurrect its deleted expense', () => {
  const prior = household([add('first', expense('ari', 350))]);
  const next = household([add('second', expense('ari', 880))]);
  const pending = { ...prior, seen: { [prior.events[0].id]: { ari: 42 } } };
  const merged = rebasePending(state(prior), state(pending), state(next));
  expect(merged.households[0].events).toEqual(next.events);
});

test('a stale tab cannot overwrite another account’s expenses for the same household', () => {
  const shared = (accountId: string): Household => ({
    ...household(), sync: { role: 'member', schema: 2, accountId, lastSeq: 0, lastTextRev: 0 },
  });
  const a = shared('a'), b = shared('b');
  const current = { ...b, events: [add('new', expense('ari', 721))] };
  const original = { ...state(a), parked: { b: [b] } };
  const pending = { ...state({ ...a, name: 'Pending' }), parked: { b: [b] } };
  const saved = { ...state(current), parked: { a: [a] } };
  const merged = rebasePending(original, pending, saved);
  expect(merged.households).toEqual([current]);
  expect(merged.parked?.a).toEqual(pending.households);
});

test('a pending sync setup with replacement ids cannot delete a newer local ledger', () => {
  const h = household();
  const staged: Household = {
    ...h, id: 'promoted', youId: 'owner',
    sync: { role: 'owner', schema: 2, lastSeq: 0, lastTextRev: 0, accountId: 'a' },
  };
  const event = add('other-tab', expense('ari', 5000));
  const merged = rebasePending(state(h), state(staged), state({ ...h, events: [event] }));
  expect(merged.households.flatMap((x) => x.events)).toEqual([event]);
});

test('a stale setup cannot supply member event ids for a newer local roster', () => {
  const h = prepareForSync(household());
  const ready = prepareSyncSetup(h);
  const staged = { ...ready, sync: { ...ready.sync, accountId: 'owner' } };
  const newer = {
    ...h, people: [...h.people, { id: 'noah', name: 'Noah', groupId: 'unit', joined: false }],
    groups: [...h.groups, { id: 'unit', memberIds: ['noah'], color: 'mint' as const }],
  };
  expect(rebasePending(state(h), state(staged), state(newer)).households).toEqual([newer]);
});
