import { expect, test, vi } from 'vitest';
import { household, sum } from '@/core/__tests__/helpers';
import { GROUP_COLORS, type Key } from '@/core';
import { draftShares, editShare, equalDraft, matchesDraft, splitFor, type ShareEditor } from '../draft';

vi.mock('../../hooks', () => ({}));

const h = household();
const start: ShareEditor = { id: 'ys', before: equalDraft(), input: '' };
function type(keys: string, editor = start, amount = 10000) {
  let result = { editor, split: editor.before };
  for (const key of keys) result = editShare(h, amount, result.editor, key as Key);
  return result;
}

test('each digit uses the starting weights, without transferring rounding errors between neighbours', () => {
  const before = { ...equalDraft(), custom: { ys: 2000, aj: 1700, m: 6300 }, customFor: 10000 };
  const { split, editor } = type('12.34', { ...start, before });
  expect(splitFor(h, split, 10000)).toEqual({ mode: 'exact', shares: { ys: 1234, aj: 1862, m: 6904 } });
  const back = editShare(h, 10000, editor, 'back');
  expect(editShare(h, 10000, back.editor, '4').split).toEqual(split);
});

test('zero is an exact share, deleting it restores the prior custom shares and exclusions', () => {
  const before = { ...equalDraft(), out: ['m'], custom: { ys: 1800, aj: 8200 }, customFor: 10000 };
  const zero = type('0', { ...start, before });
  expect(zero.split.custom).toEqual({ ys: 0, aj: 10000 });
  const back = editShare(h, 10000, zero.editor, 'back');
  expect(back.split).toBe(before);
  expect(back.editor.input).toBe('');
  expect(back.editor.problem).toBeUndefined();
});

test('over-total keys leave the accepted prefix and split intact until corrected', () => {
  const first = type('9', start, 500);
  expect(first.split).toBe(start.before);
  expect(first.editor.input).toBe('');
  expect(first.editor.problem).toBe('Enter €5.00 or less.');
  expect(type('.00', first.editor, 500)).toEqual(first);
  expect(editShare(h, 500, first.editor, 'back').editor.problem).toBeUndefined();
  const rejected = type('49', start, 4800);
  expect(rejected.editor).toMatchObject({ input: '4', problem: 'Enter €48.00 or less.' });
  expect(rejected.split.custom?.ys).toBe(400);
  // Further typing must not drop the rejected digit, even if the next one would fit.
  for (const suffix of ['.00', '8', '0']) expect(type(suffix, rejected.editor, 4800)).toEqual(rejected);
  const back = editShare(h, 4800, rejected.editor, 'back');
  expect(back.split).toBe(start.before);
  const fixed = type('48', back.editor, 4800);
  expect(fixed.editor.problem).toBeUndefined();
  expect(fixed.split.custom).toEqual({ ys: 4800, aj: 0, m: 0 });
});

test.each(['12.345', '12.3456', '12.34.'])('rejects %s without reverting the accepted split and recovers on backspace', (keys) => {
  const rejected = type(keys);
  expect(rejected.editor).toMatchObject({ input: '12.34', problem: 'Use up to 2 decimal places.' });
  expect(rejected.split).toEqual(type('12.34').split);
  const fixed = editShare(h, 10000, rejected.editor, 'back');
  expect(fixed.editor.problem).toBeUndefined();
  expect(fixed.editor.input).toBe('12.3');
  expect(fixed.split.custom?.ys).toBe(1230);
});

test('yen accepts whole units only', () => {
  const yen = { ...h, currency: 'JPY' };
  const seven = editShare(yen, 80, start, '7');
  const rejected = editShare(yen, 80, seven.editor, '.');
  expect(rejected.editor.problem).toBe('Use a whole amount.');
  expect(rejected.split.custom?.ys).toBe(7);
  expect(editShare(yen, 80, rejected.editor, '5')).toEqual(rejected);
  const back = editShare(yen, 80, rejected.editor, 'back');
  expect(back.split).toBe(start.before);
  const retry = editShare(yen, 80, back.editor, '7');
  const fixed = editShare(yen, 80, retry.editor, '2');
  expect(fixed.editor.problem).toBeUndefined();
  expect(fixed.split.custom?.ys).toBe(72);
});

test('cannot edit a missing, excluded or sole remaining group, or a nonpositive total', () => {
  for (const [amount, id, out] of [[100, 'gone', []], [100, 'ys', ['ys']], [100, 'ys', ['m', 'aj']], [0, 'ys', []], [-1, 'ys', []]] as const) {
    const before = { ...equalDraft(), out: [...out] };
    const result = editShare(h, amount, { ...start, before, id }, '1');
    expect(result.split).toBe(before);
    expect(result.editor.input).toBe('');
    expect(result.editor.problem).toBeTruthy();
  }
});

test.each([2, 3, 4, 5, 6])('distributes all remaining cents across %i groups', (n) => {
  const groups = GROUP_COLORS.slice(0, n).map((color) => ({ id: color, color, memberIds: [color] }));
  const result = editShare({ ...h, groups }, 10003, { ...start, id: 'citrus' }, '8');
  expect(result.split.custom?.citrus).toBe(800);
  expect(Object.keys(result.split.custom!)).toHaveLength(n);
  expect(sum(result.split.custom!)).toBe(10003);
});

test('the draft belongs to the opening household, viewer, currency and chosen payer', () => {
  expect(matchesDraft(h, { ...h, name: 'Renamed' }, 'sam')).toBe(true);
  for (const now of [null, { ...h, id: 'new' }, { ...h, currency: 'JPY' }, { ...h, youId: 'jo' },
    { ...h, people: h.people.filter((p) => p.id !== 'sam') }, { ...h, groups: h.groups.slice(1) }]) {
    expect(matchesDraft(h, now, 'sam')).toBe(false);
  }
});

test('per-person weights change when a member leaves even if the group ID stays the same', () => {
  const home = household();
  home.people = home.people.filter((p) => p.id !== 'sam');
  home.people.find((p) => p.id === 'mia')!.groupId = 'aj';
  home.groups = [{ ...home.groups[0], memberIds: ['ari'] }, { ...home.groups[1], memberIds: ['alex', 'jo', 'mia'] }];
  const now = { ...home, people: home.people.filter((p) => p.id !== 'mia'),
    groups: [home.groups[0], { ...home.groups[1], memberIds: ['alex', 'jo'] }] };
  const perPerson = { ...equalDraft(), weighting: 'person' as const };
  expect(draftShares(home, perPerson, 6000)).toEqual({ ys: 1500, aj: 4500 });
  expect(draftShares(now, perPerson, 6000)).toEqual({ ys: 2000, aj: 4000 });
  expect(matchesDraft(home, now, 'ari')).toBe(false);
  expect(matchesDraft(now, home, 'ari')).toBe(false);
});

test('membership compares identities, regardless of order or group size', () => {
  const ordered = { ...h, groups: h.groups.map((g) => ({ ...g, memberIds: [...g.memberIds].reverse() })).reverse() };
  expect(matchesDraft(h, ordered, 'ari')).toBe(true);
  const swapped = { ...h, groups: [{ ...h.groups[0], memberIds: ['ari', 'jo'] },
    { ...h.groups[1], memberIds: ['alex', 'sam'] }, h.groups[2]] };
  swapped.people = h.people.map((p) => ({ ...p, groupId: swapped.groups.find((g) => g.memberIds.includes(p.id))!.id }));
  expect(matchesDraft(h, swapped, 'ari')).toBe(false);
});
