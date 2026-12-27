import type { Household } from '@/core/types';
import type { State } from './store';

// A shared household can have different local copies for two accounts. Moving a copy out
// of sight is not a deletion, and it must not replace the other account's copy.
const key = (h: Household) => JSON.stringify([h.id, h.youId, h.sync?.accountId]);
const index = (s: State) => new Map(
  [...s.households, ...Object.values(s.parked ?? {}).flat()].map((h) => [key(h), h]),
);

/** Carry batched background changes over a newer disk snapshot. Expense appends and Undo
 * always run under the storage lock. A stale background write must never add back a queued
 * event missing from disk or discard one that another tab just committed. */
export function rebasePending(before: State, local: State, disk: State): State {
  const prior = index(before);
  const mine = index(local);
  const latest = index(disk);
  const merge = (list: Household[]) => list.flatMap((h) => {
    const id = key(h);
    const was = prior.get(id);
    if (!was) return [h];
    const pending = mine.get(id);
    if (!pending) return [];
    if (JSON.stringify(was) === JSON.stringify(h)) return [pending];
    // Concurrent edits use the durable household, including its matching sync cursor.
    // Uncommitted server updates can be pulled again from that cursor.
    return [{ ...h, seen: { ...pending.seen, ...h.seen } }];
  });
  const added = (list: Household[]) => list.filter((h) => !prior.has(key(h)) && !latest.has(key(h)));
  const parked: Record<string, Household[]> = {};
  for (const owner of new Set([...Object.keys(disk.parked ?? {}), ...Object.keys(local.parked ?? {})])) {
    const copies = [...merge(disk.parked?.[owner] ?? []), ...added(local.parked?.[owner] ?? [])];
    if (copies.length) parked[owner] = copies;
  }
  return {
    ...disk,
    households: [...merge(disk.households), ...added(local.households)],
    parked,
    locked: local.locked !== before.locked ? local.locked : disk.locked,
    prefs: JSON.stringify(before.prefs) !== JSON.stringify(local.prefs) ? local.prefs : disk.prefs,
  };
}
