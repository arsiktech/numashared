// Fail-before/pass-after tests for UndoLane durable Undo, 500ms repeat-tap guard, and quota retry.
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0, top: 0, left: 0, right: 0 }) }));
vi.mock('react-native-svg', () => ({ default: 'Svg', Circle: 'Circle' }));
vi.mock('@/store/store', () => ({ undo: vi.fn(), useStore: vi.fn() }));
vi.mock('@/store/ui', () => ({ quietOpens: vi.fn(), showToast: vi.fn() }));
vi.mock('../primitives', () => ({
  haptic: { medium: vi.fn(), warn: vi.fn() },
  Press: 'Press',
  T: 'T',
}));
vi.mock('../theme', () => ({ useTheme: () => ({ c: { lane: '#000', laneInk: '#fff' }, layout: 'phone' }) }));
vi.mock('../tokens', () => ({ alpha: () => '#000', fonts: { semibold: 's', bold: 'b' }, isWeb: true }));

const lane = await import('../lane');

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-28T12:00:00.000Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('UndoLane repeat-tap guard and quota recovery', () => {
  test('80 ms rapid double-click removes only €20 and preserves €10; deliberate tap after 500 ms removes €10', async () => {
    const undoneIds: string[] = [];
    const toasts: string[] = [];
    const quietCalls: number[] = [];
    const controller = lane.createUndoTapController({
      undo: async (id) => {
        await new Promise((r) => setTimeout(r, 10));
        undoneIds.push(id);
        return true;
      },
      quietOpens: (ms) => quietCalls.push(ms),
      hapticMedium: vi.fn(),
      hapticWarn: vi.fn(),
      showToast: (text) => toasts.push(text),
    });

    // First tap on €20 at t=0
    const first = controller.press('ev-20');
    await vi.advanceTimersByTimeAsync(10);
    await expect(first).resolves.toBe('undone');
    expect(undoneIds).toEqual(['ev-20']);
    expect(toasts).toEqual(['Undone. Nothing was shared.']);

    // Accidental second tap 80 ms after first tap (now targeting €10 underneath) must be ignored
    await vi.advanceTimersByTimeAsync(70);
    await expect(controller.press('ev-10')).resolves.toBe('ignored');
    expect(undoneIds).toEqual(['ev-20']);

    // Deliberate second tap after 500 ms cooldown removes €10
    await vi.advanceTimersByTimeAsync(430);
    const second = controller.press('ev-10');
    await vi.advanceTimersByTimeAsync(10);
    await expect(second).resolves.toBe('undone');
    expect(undoneIds).toEqual(['ev-20', 'ev-10']);
    expect(quietCalls.every((ms) => ms === 500)).toBe(true);
  });

  test('arms the 500 ms repeat-tap guard unconditionally even when undo() returns false after a delayed cross-tab change', async () => {
    const undoneIds: string[] = [];
    const toasts: string[] = [];
    const controller = lane.createUndoTapController({
      undo: async (id) => {
        await new Promise((r) => setTimeout(r, 120));
        if (id === 'ev-20') return false;
        undoneIds.push(id);
        return true;
      },
      quietOpens: vi.fn(),
      hapticMedium: vi.fn(),
      hapticWarn: vi.fn(),
      showToast: (text) => toasts.push(text),
    });

    const first = controller.press('ev-20');
    // Rapid tap while first Undo is still awaiting the cross-tab lock is ignored
    await vi.advanceTimersByTimeAsync(80);
    await expect(controller.press('ev-20')).resolves.toBe('ignored');

    // First Undo resolves false at t=120 ms (e.g. another tab synced ev-20)
    await vi.advanceTimersByTimeAsync(40);
    await expect(first).resolves.toBe('already-shared');
    expect(toasts).toEqual(['Already shared. Void it from history.']);

    // Tap 80 ms AFTER ev-20 returned false (now targeting ev-10) is STILL guarded
    await vi.advanceTimersByTimeAsync(80);
    await expect(controller.press('ev-10')).resolves.toBe('ignored');
    expect(undoneIds).toEqual([]);

    // Deliberate tap after the full 500 ms guard completes removes ev-10
    await vi.advanceTimersByTimeAsync(420);
    const second = controller.press('ev-10');
    await vi.advanceTimersByTimeAsync(120);
    await expect(second).resolves.toBe('undone');
    expect(undoneIds).toEqual(['ev-10']);
  });

  test('storage-write error on Undo does not arm the 500 ms guard and allows immediate retry once storage recovers', async () => {
    let fail = true;
    const undoneIds: string[] = [];
    const toasts: string[] = [];
    const hapticWarn = vi.fn();
    const hapticMedium = vi.fn();
    const controller = lane.createUndoTapController({
      undo: async (id) => {
        await new Promise((r) => setTimeout(r, 10));
        if (fail) throw new Error('Couldn’t save on this phone. Free up some space, then try again.');
        undoneIds.push(id);
        return true;
      },
      quietOpens: vi.fn(),
      hapticMedium,
      hapticWarn,
      showToast: (text) => toasts.push(text),
    });

    // First attempt hits QuotaExceededError
    const first = controller.press('ev-20');
    await vi.advanceTimersByTimeAsync(10);
    await expect(first).resolves.toBe('error');
    expect(hapticWarn).toHaveBeenCalledTimes(1);
    expect(toasts).toEqual(['Couldn’t save on this phone. Free up some space, then try again.']);
    expect(undoneIds).toEqual([]);

    // Storage recovers; immediate retry only 20 ms later succeeds cleanly without waiting 500 ms
    fail = false;
    await vi.advanceTimersByTimeAsync(20);
    const retry = controller.press('ev-20');
    await vi.advanceTimersByTimeAsync(10);
    await expect(retry).resolves.toBe('undone');
    expect(hapticMedium).toHaveBeenCalledTimes(1);
    expect(undoneIds).toEqual(['ev-20']);
    expect(toasts.at(-1)).toBe('Undone. Nothing was shared.');
  });
});
