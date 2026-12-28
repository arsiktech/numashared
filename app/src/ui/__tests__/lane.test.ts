import { afterEach, expect, test, vi } from 'vitest';
import { expense, household } from '@/core/__tests__/helpers';
import * as store from '@/store/store';
import { UndoLane } from '../lane';

const disk = vi.hoisted(() => ({ setItem: vi.fn(async (_key: string, _value: string) => {}) }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: disk }));
vi.mock('react-native', () => ({ View: 'view' }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock('react-native-svg', () => ({ default: 'svg', Circle: 'circle' }));
vi.mock('../primitives', () => ({ Press: 'button', T: 'span', haptic: { medium() {}, warn() {} } }));
vi.mock('../theme', () => ({ useTheme: () => ({ c: {}, layout: 'phone' }) }));
vi.mock('../tokens', () => ({ alpha: () => '', fonts: {}, isWeb: true }));

// Keep the mounted lane's refs while rendering each new store snapshot in Node.
const refs: { current: unknown }[] = [];
let slot = 0;
vi.mock('react', async (original) => ({
  ...await original<typeof import('react')>(),
  useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
  useRef: (current: unknown) => refs[slot++] ??= { current },
  useState: (now: number) => [now], useEffect() {},
}));

function pressUndo() {
  slot = 0;
  const lane = UndoLane()!;
  const button = lane.props.children.props.children.find((child: { type: string }) => child.type === 'button');
  return button.props.onPress();
}

afterEach(() => vi.useRealTimers());

test('a double tap can undo only the displayed expense, then an intentional Undo can remove the earlier one', async () => {
  vi.useFakeTimers();
  const h = household();
  store.putHousehold(h);
  const first = await store.addExpense(h, expense('ari', 1000), 'Ten');
  const second = await store.addExpense(h, expense('ari', 2000), 'Twenty');
  const ids = () => store.getState().households[0].events.map(e => e.id);
  disk.setItem.mockRejectedValueOnce(new Error('Full'));
  await pressUndo();
  expect(ids()).toEqual([first, second]);
  await pressUndo();
  expect(ids()).toEqual([first]);
  vi.advanceTimersByTime(80);
  await pressUndo();
  expect(ids()).toEqual([first]);
  vi.advanceTimersByTime(600);
  await pressUndo();
  expect(ids()).toEqual([]);
});
