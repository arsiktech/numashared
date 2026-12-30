import { beforeEach, expect, test, vi } from 'vitest';
import { createElement, useState, type ReactNode } from 'react';
import { reduce, type Household } from '@/core';
import { add, expense, household, revise, voidIt } from '@/core/__tests__/helpers';
import { keepVersion, putHousehold, restoreRecord, setOpeningBalance, undo } from '@/store/store';
import Opening from '@/app/setup/opening';
import { RecordDetail } from '@/features/detail/content';
import { SyncLine } from '@/features/home/syncline';
import { UndoLane } from '../lane';

// Render through Press and CTA to check the web marker and the deliberate action together.
const { renderToStaticMarkup } = await import(/* @vite-ignore */ ['react-dom', 'server'].join('/'));
type Button = { accessibilityLabel: string; dataSet?: Record<string, string>; onPress: () => void };
const buttons = new Map<string, Button>();
const children = ({ children }: { children: ReactNode }) => children;
let h: Household;
vi.mock('react', async (load) => {
  const react = await load<typeof import('react')>();
  return { ...react, useState: vi.fn(react.useState) };
});
vi.mock('react-native', () => ({
  View: (props: { children: ReactNode }) => children(props), Text: () => null, StyleSheet: { create: Object },
  Pressable: (props: Button) => { buttons.set(props.accessibilityLabel, props); return null; },
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock('react-native-svg', () => ({ default: () => null, Circle: () => null }));
vi.mock('expo-haptics', () => ({}));
vi.mock('expo-router', () => ({ useLocalSearchParams: () => ({}), useRouter: () => ({ canGoBack: () => true, back: vi.fn() }) }));
vi.mock('@/store/store', () => ({
  activeHousehold: () => h, ledgerOf: (home: Household) => reduce(home),
  yourGroup: () => h.groups[0], groupOfPerson: () => h.groups[0],
  useStore: (select: (state: unknown) => unknown) => select({ prefs: {}, recent: [{ at: Date.now(), eventId: 'new', label: 'Expense' }] }),
  undo: vi.fn(() => true), restoreRecord: vi.fn(), keepVersion: vi.fn(), putHousehold: vi.fn(), setOpeningBalance: vi.fn(),
}));
vi.mock('@/store/ui', () => ({ quietOpens: vi.fn(), showToast: vi.fn() }));
vi.mock('@/sync/runtime', () => ({ useSyncStatus: () => ({}) }));
vi.mock('@/features/account/session', () => ({}));
vi.mock('@/features/onboarding/chrome', () => ({
  Screen: ({ footer }: { footer: ReactNode }) => footer, ScreenHeader: () => null, Segmented: () => null,
}));
vi.mock('../money-ui', () => ({ BigAmount: () => null, Keypad: () => null }));
vi.mock('../sheet', () => ({ SheetScrollView: (props: { children: ReactNode }) => children(props), useSheet: () => ({}) }));
vi.mock('../theme', () => ({ useTheme: () => ({ c: {}, tone: () => ({}) }) }));
vi.mock('../tokens', () => ({ isWeb: true, isAndroid: false, thisDevice: 'this device', fonts: {}, radius: {}, orb: {}, alpha: vi.fn() }));
vi.mock('../icons', () => ({ House: () => null, Close: () => null, CategoryIcon: () => null, Checks: () => null, CloudOff: () => null }));

beforeEach(() => {
  vi.clearAllMocks();
  buttons.clear();
  h = household([add('food', expense('ari', 1800))]);
});

function activate(label: string) {
  const button = buttons.get(label);
  expect(button, label).toBeDefined();
  expect(button!.dataSet?.['sheet-no-return'], label).toBe('true');
  button!.onPress();
}

test('Undo skips automatic focus return but still undoes the saved event', () => {
  const onUndone = vi.fn();
  renderToStaticMarkup(createElement(UndoLane, { onUndone }));
  activate('Undo Expense');
  expect(undo).toHaveBeenCalledWith('new');
  expect(onUndone).toHaveBeenCalledOnce();
});

test.each(['panel', 'sheet'] as const)('Restore skips focus return in the detail %s and remains actionable', (variant) => {
  h.events.push(voidIt('food'));
  renderToStaticMarkup(createElement(RecordDetail, { recordId: 'food', variant }));
  activate('Restore');
  expect(restoreRecord).toHaveBeenCalledWith(h, 'food', expect.any(String));
});

test('each Keep action skips focus return, while Edit and Void stay eligible', () => {
  const basis = { kind: 'parent' as const, parentEventId: h.events[0].id };
  const edit = (by: string, amount: number, at: number) => ({ ...revise('food', expense('ari', amount), at, by), basis });
  const mine = edit('ari', 1200, 2000);
  h.events.push(mine, edit('sam', 1500, 2001));
  renderToStaticMarkup(createElement(RecordDetail, { recordId: 'food', variant: 'panel' }));
  for (const label of ['Edit', 'Void']) expect(buttons.get(label)!.dataSet?.['sheet-no-return']).toBeUndefined();
  expect(buttons.get('Keep Sam’s version, €15.00')?.dataSet?.['sheet-no-return']).toBe('true');
  activate('Keep your version, €12.00');
  expect(keepVersion).toHaveBeenCalledWith(h, 'food', mine.id, expect.any(String));
});

test('clearing a rejected change notice needs a deliberate press', () => {
  h.sync = { role: 'owner', schema: 2, lastSeq: 0, lastTextRev: 0, rejected: [{ eventId: 'lost', code: 'conflict', label: 'Edit', at: 1 }] };
  renderToStaticMarkup(createElement(SyncLine));
  activate('1 change couldn’t be saved. Dismiss');
  expect(putHousehold).toHaveBeenCalledWith({ ...h, sync: { ...h.sync, rejected: [] } });
});

test('saving an opening balance skips focus return and still records the selected amount', () => {
  h = household();
  // Start with Yes selected, default groups and a typed amount.
  for (const value of [true, null, null, null, '24']) vi.mocked(useState).mockReturnValueOnce([value, vi.fn()]);
  renderToStaticMarkup(createElement(Opening));
  activate('Start at €24.00');
  expect(setOpeningBalance).toHaveBeenCalledWith(h, [{ fromGroupId: 'ys', toGroupId: 'aj', amount: 2400 }]);
});
