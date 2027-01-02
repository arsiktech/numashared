import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Children, isValidElement, type ReactElement } from 'react';
import { household } from '@/core/__tests__/helpers';
import Settings from '@/app/settings';
import People from '@/app/settings/people';
import { leaveHousehold, removePerson } from '@/store/store';

// Exercise the screens' actual button and Escape handlers with a synthetic household.
const state = vi.hoisted(() => ({ slots: [] as unknown[], index: 0, cleanups: [] as (() => void)[] }));
vi.mock('react', async (load) => {
  function useState(initial: unknown) {
    const index = state.index++;
    if (!(index in state.slots)) state.slots[index] = initial;
    return [state.slots[index], (next: unknown) => { state.slots[index] = next; }];
  }
  return { ...await load<typeof import('react')>(), useState, useRef: (current: unknown) => useState({ current })[0],
    useEffect: (run: () => void | (() => void)) => { const cleanup = run(); if (cleanup) state.cleanups.push(cleanup); } };
});
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('expo-router', () => ({ useRouter: () => ({ replace: vi.fn() }), useLocalSearchParams: () => ({}) }));
vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('@/store/store', () => ({
  leaveHousehold: vi.fn(), getState: () => ({ households: [] }), hasFinancialHistory: () => false,
  canRemovePerson: () => true, removePerson: vi.fn(),
}));
vi.mock('@/store/ui', () => ({ showToast: vi.fn() }));
vi.mock('@/ui/theme', () => ({ useTheme: () => ({ c: {}, tone: () => ({}) }) }));
vi.mock('@/ui/tokens', () => ({ isWeb: true, fonts: {}, alpha: vi.fn(), thisDevice: 'this device' }));
vi.mock('@/ui/icons', () => ({ VoidX: 'Icon', Close: 'Close' }));
vi.mock('@/ui/primitives', () => ({ Press: 'Press', Pill: 'Pill', T: 'Text', haptic: { success: vi.fn() } }));
vi.mock('@/features/hooks', () => ({ useHousehold: () => ({ h: household() }), nameOf: () => 'Group' }));
vi.mock('@/features/settings/parts', () => ({
  SGroup: 'Group', SRow: 'Row', SettingsShell: 'Shell', SInfo: 'Info', useDesk: () => true, usePillBg: vi.fn(),
}));
vi.mock('@/features/account/session', () => ({}));
vi.mock('@/features/onboarding/chrome', () => ({}));
vi.mock('@/features/onboarding/model', () => ({}));
vi.mock('@/features/web/kbd', () => ({}));
vi.mock('@/sync/contract', () => ({}));
vi.mock('@/sync/config', () => ({}));
vi.mock('@/sync/engine', () => ({}));
vi.mock('@/sync/runtime', () => ({}));

type Element = ReactElement<any>;
const focus = vi.fn();
const row = { getClientRects: () => [{}], closest: () => null, querySelector: () => ({ focus }) };
function find(node: Element, label: string): Element | undefined {
  if (node.props.ref) node.props.ref.current = row;
  if ((node.props.accessibilityLabel ?? node.props.a11y ?? node.props.title) === label) return node;
  for (const child of Children.toArray(node.props.children)) {
    if (!isValidElement(child)) continue;
    const match = find(child, label);
    if (match) return match;
  }
}
function render(people: boolean) {
  state.cleanups.splice(0).forEach((cleanup) => cleanup());
  state.index = 0;
  if (people) return People();
  const row = find(Settings(), 'Danger zone')!.props.children;
  return row.type(row.props);
}

beforeEach(() => {
  vi.clearAllMocks();
  state.slots.length = 0;
  vi.stubGlobal('window', new EventTarget());
  vi.stubGlobal('document', { querySelector: () => null });
});
afterEach(() => {
  state.cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.unstubAllGlobals();
});

test.each([
  { people: false, trigger: 'Delete Test home', yes: 'Yes, delete test home' },
  { people: true, trigger: 'Remove Mia', yes: 'Yes, remove Mia' },
])('Escape disarms $trigger and a fresh deliberate confirmation still works', async ({ people, trigger, yes }) => {
  const button = (label: string) => find(render(people), label);
  const action = people ? removePerson : leaveHousehold;
  button(trigger)!.props.onPress();
  expect(button(yes)!.props.sheetReturn).toBe('skip');
  const escape = () => Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' });
  const handled = escape();
  handled.preventDefault();
  window.dispatchEvent(handled);
  expect(button(yes)).toBeDefined();
  window.dispatchEvent(escape());
  expect(button(yes)).toBeUndefined();
  expect(focus).toHaveBeenCalledOnce();
  expect(action).not.toHaveBeenCalled();
  button(trigger)!.props.onPress();
  await button(yes)!.props.onPress();
  expect(action).toHaveBeenCalledOnce();
});
