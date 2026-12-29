import { beforeEach, expect, test, vi } from 'vitest';
import { Children, isValidElement, type ReactElement } from 'react';
import { reduce, GROUP_COLORS, type Household } from '@/core';
import { household } from '@/core/__tests__/helpers';
import { AddSheet } from '@/sheets/add';
import { Keypad, SplitBar } from '@/ui/money-ui';
import { SplitHeading } from '../split-heading';

// Render the sheet's elements without a native runtime. Dispatch a burst of keys against one
// render so a handler that only reads the last render's input loses digits in this test.
const ui = vi.hoisted(() => ({ slots: [] as unknown[], index: 0, close: vi.fn(), toast: vi.fn(), add: vi.fn() }));
vi.mock('react', async (load) => {
  function useState(initial: unknown) {
    const i = ui.index++;
    if (!(i in ui.slots)) ui.slots[i] = typeof initial === 'function' ? initial() : initial;
    return [ui.slots[i], (next: unknown) => { ui.slots[i] = typeof next === 'function' ? next(ui.slots[i]) : next; }];
  }
  return { ...await load<typeof import('react')>(), useState, useRef: (current: unknown) => useState({ current })[0],
    useMemo: (f: () => unknown) => f(), useEffect: (f: () => void) => f() };
});
let h: Household;
vi.mock('@/store/store', () => ({
  useStore: () => h, getState: () => h, activeHousehold: () => h, ledgerOf: (a: Household) => reduce(a),
  groupOfPerson: () => h.groups[0], yourGroup: () => h.groups[0], addExpense: ui.add,
}));
vi.mock('@/store/ui', () => ({ useUI: () => true, showToast: ui.toast }));
vi.mock('@/sync/contract', () => ({ useContract: () => ({}) }));
vi.mock('react-native', () => ({ View: 'View', TextInput: 'Input', Pressable: 'Pressable', ScrollView: 'Scroll' }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({}) }));
vi.mock('@/ui/theme', () => ({ useTheme: () => ({ c: {}, tone: () => ({}), fontScale: 1, height: 844, width: 390 }) }));
vi.mock('@/ui/tokens', () => ({ isWeb: true, fonts: {}, alpha: vi.fn() }));
vi.mock('@/ui/sheet', () => ({ Sheet: 'Sheet', SheetScrollView: 'Scroll', useSheet: () => ({ close: ui.close }), saveGuard: () => ({ current: false }) }));
vi.mock('@/ui/icons', () => ({ CategoryIcon: 'Icon' }));
vi.mock('@/ui/primitives', () => ({ Avatar: 'Avatar', CTA: 'CTA', Press: 'Press', T: 'Text', TChip: 'Chip', haptic: { warn: vi.fn(), tick: vi.fn(), medium: vi.fn() } }));

type Element = ReactElement<any>;
function find(tree: Element, type: unknown): Element | undefined {
  if (tree.type === type) return tree;
  for (const child of Children.toArray(tree.props.children)) {
    if (!isValidElement(child)) continue;
    const match = find(child, type);
    if (match) return match;
  }
}
function render() {
  ui.index = 0;
  const outer = AddSheet({ spec: { type: 'add', key: 1 }, onClosed: ui.close })!;
  const sheet = outer.type(outer.props);
  const body = sheet.props.children;
  const tree = body.type(body.props);
  return { tree, key: find(tree, Keypad)!.props.onKey, heading: find(tree, SplitHeading)!.props,
    cta: find(tree, 'CTA')!.props, bar: find(tree, SplitBar)!.props };
}
beforeEach(() => {
  h = household();
  ui.index = ui.slots.length = 0;
  vi.clearAllMocks();
});

test('rapid keys keep the accepted share, block Add and recover on backspace', async () => {
  const amount = render().key;
  amount('4'); amount('8');
  render().heading.onToggle();
  const editing = render();
  for (const key of '12.345') editing.key(key);
  await editing.cta.onPress();
  const bad = render();
  expect(bad.bar.segments[0].share).toBe(1234);
  expect(bad.heading.problem).toBe('Use up to 2 decimal places.');
  expect(bad.cta).toMatchObject({ label: 'Check the share', accessibilityLabel: 'Check the share', disabled: true });
  await bad.cta.onPress();
  expect(ui.add).not.toHaveBeenCalled();
  bad.key('back');
  const fixed = render();
  expect(fixed.cta.disabled).toBe(false);
  await fixed.cta.onPress();
  expect(ui.add.mock.calls[0][1].split.shares.ys).toBe(1230);
});

test('ignore zero before layout, scroll when measured keypad space is short', () => {
  const measure = (height: number) => render().tree.props.children[2].props.onLayout({ nativeEvent: { layout: { height } } });
  measure(0);
  expect(find(render().tree, 'Scroll')).toBeUndefined();
  measure(160);
  expect(find(render().tree, 'Scroll')).toBeDefined();
});

test('a payer lost before the next render closes the sheet without submitting', async () => {
  render().key('9');
  const { cta } = render();
  h = { ...h, people: h.people.filter((p) => p.id !== h.youId) };
  await cta.onPress();
  expect(ui.add).not.toHaveBeenCalled();
  expect(ui.close).toHaveBeenCalledOnce();
  expect(ui.toast).toHaveBeenCalledWith('Household changed. Reopen the expense to check who paid.');
});

test('six cards wrap above a separate strip with five draggable boundaries', () => {
  const segments = GROUP_COLORS.map((groupId) => ({ groupId, name: groupId, share: 20576, tone: { band: '', ink: '', deep: '' } }));
  const bar = () => { ui.index = 0; return SplitBar({ segments, currency: 'EUR', onShares: vi.fn() }); };
  bar().props.onLayout({ nativeEvent: { layout: { width: 358 } } });
  const [grid, strip] = bar().props.children;
  expect(grid.props.style.flexWrap).toBe('wrap');
  expect(grid.props.children).toHaveLength(6);
  for (const card of grid.props.children) expect(card.props.children[1].props.children).toBe('€205.76');
  expect(strip.props.children[1]).toHaveLength(5);
});
