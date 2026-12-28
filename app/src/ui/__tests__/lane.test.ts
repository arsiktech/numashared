import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { ReactElement } from 'react';

type Recent = { eventId: string; householdId: string; at: number; label: string };
type PressProps = { onPress?: () => unknown; disabled?: boolean };
const FAIL_MSG = 'Couldn’t save on this phone. Free up some space, then try again.';

const h = vi.hoisted(() => {
  let c = 0;
  const slots: unknown[] = [], toasts: string[] = [];
  let recent: Recent[] = [], locked = false, impl: (id: string) => unknown = async () => true;
  class MockSaveError extends Error {}
  return {
    reset() { slots.length = 0; c = 0; },
    begin() { c = 0; },
    useState<T>(init: T | (() => T)): [T, (v: T | ((p: T) => T)) => void] {
      const i = c++;
      if (!(i in slots)) slots[i] = typeof init === 'function' ? (init as () => T)() : init;
      return [slots[i] as T, (v) => { slots[i] = typeof v === 'function' ? (v as (p: T) => T)(slots[i] as T) : v; }];
    },
    useRef<T>(init: T) { const i = c++; if (!(i in slots)) slots[i] = { current: init }; return slots[i] as { current: T }; },
    useEffect() { c++; },
    get recent() { return recent; }, set recent(v: Recent[]) { recent = v; },
    get locked() { return locked; }, set locked(v: boolean) { locked = v; },
    toasts, undoSpy: vi.fn((id: string) => impl(id)),
    setUndo(fn: (id: string) => unknown) { impl = fn; }, SaveError: MockSaveError,
  };
});

vi.mock('react', async () => ({ ...(await vi.importActual<typeof import('react')>('react')), useState: h.useState, useRef: h.useRef, useEffect: h.useEffect }));
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('react-native-svg', () => ({ default: 'Svg', Circle: 'Circle' }));
vi.mock('@/store/store', () => ({ SaveError: h.SaveError, SAVE_FAILED_MESSAGE: FAIL_MSG, undo: (id: string) => h.undoSpy(id), useStore: (sel: (s: { locked: boolean; recent: Recent[] }) => unknown) => sel({ locked: h.locked, recent: h.recent }) }));
vi.mock('@/store/ui', () => ({ quietOpens: vi.fn(), showToast: (t: string) => h.toasts.push(t) }));
vi.mock('../primitives', () => ({ Press: 'Press', T: 'T', haptic: { medium: vi.fn(), warn: vi.fn() } }));
vi.mock('../theme', () => ({ useTheme: () => ({ c: { lane: '#111', laneInk: '#fff' }, layout: 'phone' }) }));
vi.mock('../tokens', () => ({ alpha: (c: string) => c, fonts: { semibold: 'sb', bold: 'b' }, isWeb: true }));

const { UndoLane } = await import('../lane');

function findPress(node: unknown): PressProps | null {
  if (!node || typeof node !== 'object') return null;
  const el = node as ReactElement<{ children?: unknown } & PressProps>;
  if (el.type === 'Press') return el.props;
  const kids = el.props?.children;
  return Array.isArray(kids) ? kids.map(findPress).find(Boolean) ?? null : kids ? findPress(kids) : null;
}
const press = (): PressProps => { h.begin(); const p = findPress(UndoLane()); if (!p) throw new Error('missing Press'); return p; };
const twoRecent = () => { const at = Date.now(); return [{ eventId: 'e1', householdId: 'h1', at, label: 'Coffee · €5' }, { eventId: 'e2', householdId: 'h1', at, label: 'Dinner · €40' }]; };

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-28T12:00:00.000Z')); h.reset(); h.recent = []; h.locked = false; h.toasts.length = 0; h.undoSpy.mockClear(); h.setUndo(async () => true); });
afterEach(() => { vi.useRealTimers(); });

describe('UndoLane double-click guard and quota-failure retry', () => {
  test('blocks 80 ms double-tap on previous expense, allows deliberate tap after 500 ms', async () => {
    h.recent = twoRecent();
    h.setUndo(async (id) => { h.recent = h.recent.filter((r) => r.eventId !== id); return true; });
    await press().onPress?.();
    expect(h.undoSpy).toHaveBeenCalledTimes(1);
    expect(h.undoSpy).toHaveBeenLastCalledWith('e2');
    expect(h.toasts).toEqual(['Undone. Nothing was shared.']);

    vi.advanceTimersByTime(80);
    await press().onPress?.();
    expect(h.undoSpy).toHaveBeenCalledTimes(1);
    expect(h.recent.map((r) => r.eventId)).toEqual(['e1']);

    vi.advanceTimersByTime(500);
    await press().onPress?.();
    expect(h.undoSpy).toHaveBeenCalledTimes(2);
    expect(h.undoSpy).toHaveBeenLastCalledWith('e1');
    expect(h.recent).toEqual([]);
  });

  test('awaits in-flight undo and blocks concurrent taps before confirmation', async () => {
    h.recent = [{ eventId: 'e1', householdId: 'h1', at: Date.now(), label: 'Taxi · €20' }];
    let done!: (ok: boolean) => void;
    h.setUndo(() => new Promise<boolean>((r) => { done = r; }));
    const a = press().onPress?.(), b = press().onPress?.();
    expect(h.undoSpy).toHaveBeenCalledTimes(1);
    expect(h.toasts).toEqual([]);
    done(true); await a; await b;
    expect(h.toasts).toEqual(['Undone. Nothing was shared.']);
  });

  test('arms 500 ms repeat-tap guard even when undo() returns false', async () => {
    h.recent = twoRecent();
    h.setUndo(async (id) => id === 'e1');
    await press().onPress?.();
    expect(h.toasts).toEqual(['Already shared. Void it from history.']);

    h.recent = [h.recent[0]]; vi.advanceTimersByTime(80);
    await press().onPress?.();
    expect(h.undoSpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(500);
    await press().onPress?.();
    expect(h.undoSpy).toHaveBeenCalledTimes(2);
    expect(h.undoSpy).toHaveBeenLastCalledWith('e1');
  });

  test('on storage failure shows toast and stays immediately retryable without 500 ms lock', async () => {
    h.recent = [{ eventId: 'e1', householdId: 'h1', at: Date.now(), label: 'Lunch · €14' }];
    let fail = true;
    h.setUndo(async (id) => { if (fail) throw new h.SaveError(FAIL_MSG); h.recent = h.recent.filter((r) => r.eventId !== id); return true; });
    await press().onPress?.();
    expect(h.toasts).toEqual([FAIL_MSG]);
    expect(h.toasts.some((t) => t.includes('Undone') || t.includes('Already shared'))).toBe(false);
    expect(h.recent.map((r) => r.eventId)).toEqual(['e1']);

    fail = false; vi.advanceTimersByTime(10);
    await press().onPress?.();
    expect(h.undoSpy).toHaveBeenCalledTimes(2);
    expect(h.toasts).toEqual([FAIL_MSG, 'Undone. Nothing was shared.']);
    expect(h.recent).toEqual([]);
  });

  test('hides Undo pill when device is locked (P1-7)', () => {
    h.recent = [{ eventId: 'e1', householdId: 'h1', at: Date.now(), label: 'Private · €14' }];
    h.locked = true;
    h.begin();
    expect(UndoLane()).toBeNull();
  });
});
