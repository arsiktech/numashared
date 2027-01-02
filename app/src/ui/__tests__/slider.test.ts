import { expect, test, vi } from 'vitest';
import { adjustShare } from '../slider';

test('a keyboard split adjusts by a cent without leaving the available pair or submitting', () => {
  const move = vi.fn();
  const event = { altKey: false, ctrlKey: false, metaKey: false, defaultPrevented: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
  for (const key of ['ArrowLeft', 'ArrowRight', 'Home', 'End', 'Tab', 'Escape', 'Enter']) {
    adjustShare({ ...event, key }, 600, 1201, move);
  }
  adjustShare({ ...event, key: 'ArrowDown' }, 0, 1201, move);
  adjustShare({ ...event, key: 'ArrowUp' }, 1201, 1201, move);
  adjustShare({ ...event, key: 'ArrowRight', altKey: true }, 600, 1201, move);
  expect(move.mock.calls.flat()).toEqual([599, 601, 0, 1201, 0, 1201]);
  expect(event.preventDefault).toHaveBeenCalledTimes(6);
  expect(event.stopPropagation).toHaveBeenCalledOnce();
});

test('zero, single-cent and uneven pairs stay bounded through repeated adjustments', () => {
  for (const total of [0, 1, 1201]) {
    const move = vi.fn();
    const event = { altKey: false, ctrlKey: false, metaKey: false, defaultPrevented: false, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    let a = Math.floor(total / 2);
    for (const key of ['Home', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'End', 'ArrowRight', 'ArrowDown']) {
      adjustShare({ ...event, key }, a, total, move);
      a = move.mock.lastCall![0];
      expect(a).toBeGreaterThanOrEqual(0);
      expect(a).toBeLessThanOrEqual(total);
    }
    expect(move.mock.calls.flat()).toEqual([0, 0, Math.min(1, total), 0, total, total, Math.max(0, total - 1)]);
  }
});
