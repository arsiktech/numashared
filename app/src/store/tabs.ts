import type { Household } from '@/core/types';
import type { State } from './store';

// A shared household can have different local copies for two accounts. Moving a copy out
// of sight is not a deletion, and it must not replace the other account's copy.
const key = (h: Household, owner: string | null = h.sync?.accountId ?? null) => JSON.stringify([h.id, h.youId, owner]);
const index = (s: State) => new Map(
  [...s.households, ...Object.values(s.parked ?? {}).flat()].map((h) => [key(h), h]),
);

// Keep the durable cursor and queue, but a stale snapshot cannot grant write
// access. Only the server can reopen a membership it previously archived.
function preserveArchive(durable: Household, pending?: Household): Household {
  if (!pending?.sync?.frozen || !durable.sync || durable.sync.frozen) return durable;
  return { ...durable, sync: { ...durable.sync, frozen: true } };
}

// An unowned copy can acquire an account while storage is busy. Follow only a unique
// new owner of the same membership, never an existing copy parked for another account.
export function currentCopy(h: Household, before: State, current: State) {
  const copies = index(current);
  const same = copies.get(key(h));
  if (same || h.sync?.accountId) return same;
  const prior = index(before);
  const claimed = [...copies.values()].filter((x) =>
    x.id === h.id && x.youId === h.youId && x.sync?.accountId && !prior.has(key(x)));
  return claimed.length === 1 ? claimed[0] : undefined;
}

// A local addPerson appends a person and their own group. Carry that edit over a
// concurrent expense only if both rosters still have the original membership intact.
function appended<T>(before: T[], local: T[], disk: T[]) {
  return local.length > before.length && JSON.stringify(disk) === JSON.stringify(before)
    && JSON.stringify(local.slice(0, before.length)) === JSON.stringify(before);
}

/** Carry batched background changes over a newer disk snapshot. Expense appends and Undo
 * always run under the storage lock. A stale background write must never add back a queued
 * event missing from disk or discard one that another tab just committed. */
export function rebasePending(before: State, local: State, disk: State): State {
  const prior = index(before);
  const mine = index(local);
  const latest = index(disk);
  const additions = [...mine.values()].filter((h) => !prior.has(key(h)) && !latest.has(key(h)));
  const added = (list: Household[]) => list.filter((h) => additions.includes(h)).map((h) => {
    if (!h.sync?.accountId) return h;
    const was = prior.get(key(h, null));
    const durable = latest.get(key(h, null));
    if (!was || !durable || currentCopy(was, before, local) !== h) return h;
    // An owner can be assigned to an existing shared copy. A local household
    // needs a fresh setup with event ids for its entire durable roster.
    if (!durable.sync) return durable;
    if (JSON.stringify(was) === JSON.stringify(durable)) return h;
    // Keep the new account and its visibility, but take the durable queue (including Undo).
    return preserveArchive({ ...durable, sync: { ...durable.sync, accountId: h.sync.accountId } }, h);
  });
  const merge = (list: Household[]) => list.flatMap((h) => {
    const id = key(h);
    const was = prior.get(id);
    const pending = mine.get(id);
    if (!was) return [preserveArchive(h, pending)];
    if (!pending) {
      // An older sync setup may have replaced every id. Never splice old ids into
      // the promoted copy. Keep a concurrently changed local ledger recoverable.
      const remapped = !was.sync && !h.sync && additions.some((x) =>
        x.sync && x.id !== h.id && x.createdAt === h.createdAt && x.inviteCode === h.inviteCode);
      return remapped && JSON.stringify(was.events) !== JSON.stringify(h.events) ? [h] : [];
    }
    if (JSON.stringify(was) === JSON.stringify(h)) return [pending];
    // Concurrent edits use the durable household, including its matching sync cursor.
    // Uncommitted server updates can be pulled again from that cursor.
    const keepPerson = !h.sync && !pending.sync && appended(was.people, pending.people, h.people)
      && appended(was.groups, pending.groups, h.groups);
    return [{
      ...preserveArchive(h, pending), name: was.name === h.name ? pending.name : h.name,
      ...(keepPerson ? { people: pending.people, groups: pending.groups } : {}),
      seen: { ...pending.seen, ...h.seen },
    }];
  });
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
