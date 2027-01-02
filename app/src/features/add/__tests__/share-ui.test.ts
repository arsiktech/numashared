import { beforeEach, expect, test, vi } from 'vitest';
import { Children, isValidElement, type ReactElement } from 'react';
import { reduce, GROUP_COLORS, type Household } from '@/core';
import { add, expense, household } from '@/core/__tests__/helpers';
import { AddSheet } from '@/sheets/add';
import { Keypad, SplitBar, Word } from '@/ui/money-ui';
import { NoteLine } from '../parts';
import { SplitHeading } from '../split-heading';

// Render the sheet's elements without a native runtime. Dispatch a burst of keys against one
// render so a handler that only reads the last render's input loses digits in this test.
const ui = vi.hoisted(() => ({ slots: [] as unknown[], index: 0, close: vi.fn(), toast: vi.fn(), add: vi.fn(), revise: vi.fn() }));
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
  groupOfPerson: () => h.groups[0], yourGroup: () => h.groups[0], addExpense: ui.add, reviseExpense: ui.revise,
}));
vi.mock('@/store/ui', () => ({ useUI: () => true, showToast: ui.toast }));
vi.mock('@/sync/contract', () => ({ useContract: () => ({}) }));
vi.mock('react-native', () => ({ View: 'View', TextInput: 'Input', Pressable: 'Pressable', ScrollView: 'Scroll' }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({}) }));
vi.mock('@/ui/theme', () => ({ useTheme: () => ({ c: {}, tone: () => ({}), fontScale: 1, height: 844, width: 390 }) }));
vi.mock('@/ui/tokens', () => ({ isWeb: true, fonts: {}, alpha: vi.fn() }));
vi.mock('@/ui/sheet', () => ({ Sheet: 'Sheet', SheetScrollView: 'Scroll', useSheet: () => ({ close: ui.close, canAct: () => true }), saveGuard: () => ({ current: false }) }));
vi.mock('@/ui/icons', () => ({ CategoryIcon: 'Icon' }));
vi.mock('@/ui/primitives', () => ({ Avatar: 'Avatar', CTA: 'CTA', Press: 'Press', T: 'Text', TChip: 'Chip', haptic: { warn: vi.fn(), tick: vi.fn(), medium: vi.fn() } }));

type Element = ReactElement<any>;
function find(tree: Element, type: unknown, label?: string): Element | undefined {
  if (tree.type === type && (!label || tree.props.accessibilityLabel?.startsWith(label))) return tree;
  for (const child of Children.toArray(tree.props.children)) {
    if (!isValidElement(child)) continue;
    const match = find(child, type, label);
    if (match) return match;
  }
}
function sheet(edit = false) {
  ui.index = 0;
  const outer = AddSheet({ spec: { type: 'add', key: 1, editRecordId: edit ? 'food' : undefined }, onClosed: ui.close })!;
  return outer.type(outer.props);
}
function render(edit = false) {
  const body = sheet(edit).props.children;
  const tree = body.type(body.props);
  return { tree, key: find(tree, Keypad)!.props.onKey, heading: find(tree, SplitHeading)!.props,
    cta: find(tree, 'CTA')!.props, bar: find(tree, SplitBar)!.props };
}
beforeEach(() => {
  h = household();
  ui.index = ui.slots.length = 0;
  vi.clearAllMocks();
});

function twoGroups(others = ['Mira']): Household {
  return {
    ...household(), groups: [{ id: 'a', memberIds: ['ari'], color: 'citrus' }, { id: 'b', memberIds: others, color: 'lilac' }],
    people: [{ id: 'ari', name: 'Ari', joined: true, groupId: 'a' },
      ...others.map((name) => ({ id: name, name, joined: false, groupId: 'b' }))],
  };
}
const equal = { mode: 'equal' as const, groupIds: ['a', 'b'], weighting: 'group' as const };

for (const mode of ['Add', 'Edit']) {
  const edit = mode === 'Edit';
  const form = () => render(edit);
  test.each(['49', '49.00', '12.345', '12.3456', '7.5'])(mode + ' blocks %s until the share is corrected', async (keys) => {
    h = twoGroups();
    const yen = keys === '7.5', mira = keys.startsWith('12');
    if (yen) h.currency = 'JPY';
    if (edit) h.events = [add('food', expense('ari', yen ? 80 : 4800, equal))];
    else {
      const { key } = form();
      for (const digit of yen ? '80' : '48') key(digit);
    }
    const initial = form();
    initial.heading.onToggle();
    if (mira) form().bar.onToggle('b');
    const typing = form();
    for (const key of keys) typing.key(key);
    const bad = form();
    const expected = yen ? [7, 73] : mira ? [3566, 1234] : [400, 4400];
    expect(bad.heading.problem).toBeTruthy();
    expect(find(SplitHeading(bad.heading), 'Press', 'Done')!.props.disabled).toBe(true);
    const amount = find(bad.tree, 'Press', 'Amount ')!.props.onPress;
    const other = () => bad.bar.onToggle(mira ? 'a' : 'b');
    const switchFocus = mira ? [amount, other] : [other, amount];
    // Include callbacks captured before the error, e.g. a drag already in progress.
    for (const attempt of [...switchFocus, bad.heading.onToggle, () => bad.bar.onExact(mira ? 'a' : 'b'),
      () => initial.bar.onToggle('b'), () => initial.bar.onShares(yen ? { a: 10, b: 70 } : { a: 1000, b: 3800 }),
      find(bad.tree, Word, 'Category:')!.props.onPress, find(bad.tree, NoteLine)!.props.onSubmit]) {
      await attempt();
      const blocked = form();
      expect(blocked.heading.problem).toBe(bad.heading.problem);
      expect(blocked.bar.focusId).toBe(mira ? 'b' : 'a');
      expect(blocked.bar.segments.map((s: { share: number }) => s.share)).toEqual(expected);
      expect(blocked.cta).toMatchObject({ label: 'Check the share', disabled: true });
      await blocked.cta.onPress();
    }
    expect(ui.add).not.toHaveBeenCalled();
    expect(ui.revise).not.toHaveBeenCalled();
    const { key } = form();
    key('back');
    for (const digit of yen ? '72' : mira ? '8' : '16') key(digit);
    form().heading.onToggle();
    const corrected = form();
    expect(corrected.bar.focusId).toBeNull();
    expect(corrected.heading.problem).toBeUndefined();
    expect(corrected.cta.disabled).toBe(false);
    await corrected.cta.onPress();
    const saved = edit ? ui.revise.mock.calls[0][2] : ui.add.mock.calls[0][1];
    expect(saved.split.shares).toEqual(yen ? { a: 72, b: 8 } : mira ? { a: 3562, b: 1238 } : { a: 1600, b: 3200 });
  });
}

test('a recent expense cannot replace the total or rescale a rejected share', () => {
  h = twoGroups();
  h.events = [add('food', expense('ari', 4800, equal)), add('rent', expense('ari', 6000, equal, { category: 'rent' }))];
  find(render().tree, 'Chip', 'Groceries,')!.props.onPress();
  render().heading.onToggle();
  const { key } = render();
  key('4'); key('9');
  find(render().tree, 'Chip', 'Rent,')!.props.onPress();
  const blocked = render();
  expect(blocked.heading.problem).toBe('Enter €48.00 or less.');
  expect(blocked.cta.disabled).toBe(true);
  expect(blocked.bar.segments[0].share).toBe(400);
});

test.each(['render', 'immediate submit'])('member removal with the same group ID closes on %s', async (when) => {
  h = twoGroups(['Mira', 'Noah', 'Zoya']);
  const { key } = render();
  key('6'); key('0');
  render().heading.onAction();
  const preview = render();
  expect(preview.bar.segments.map((s: { share: number }) => s.share)).toEqual([1500, 4500]);
  expect(preview.cta.disabled).toBe(false);
  h = twoGroups(['Mira', 'Noah']);
  if (when === 'render') expect(sheet()).toBeNull();
  else await preview.cta.onPress();
  expect(ui.add).not.toHaveBeenCalled();
  expect(ui.close).toHaveBeenCalledOnce();
  expect(ui.toast).toHaveBeenCalledWith('Household changed. Reopen the expense to check who paid.');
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
