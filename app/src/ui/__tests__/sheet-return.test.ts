import { beforeEach, expect, test, vi } from 'vitest';
import { createElement, Fragment, useEffect, useState, type ReactNode } from 'react';
import { reduce, type Household } from '@/core';
import { add, expense, household, opening, revise, settle, voidIt } from '@/core/__tests__/helpers';
import { keepVersion, putHousehold, restoreRecord, setOpeningBalance, undo } from '@/store/store';
import { closeSheet, openSheet } from '@/store/ui';
import ImportSheet from '@/app/import';
import Settings from '@/app/settings';
import DeleteAccount from '@/app/settings/delete-account';
import NewHousehold from '@/app/setup/new';
import Opening from '@/app/setup/opening';
import { RecordDetail } from '@/features/detail/content';
import { HistoryThread } from '@/features/history/thread';
import { Bands } from '@/features/home/bands';
import { PlanContent } from '@/features/plan/content';
import { RecordRow } from '@/features/records';
import { WebTopBar } from '@/features/web/topbar';
import { SyncLine } from '@/features/home/syncline';
import { UndoLane } from '../lane';
import { CTA } from '../primitives';
import { takeSheetFocus } from '../sheet-focus';
import { Control, dom, FocusDocument } from './focus-document';

// Render through Press and CTA to check the web marker and the deliberate action together.
const { renderToStaticMarkup } = await import(/* @vite-ignore */ ['react-dom', 'server'].join('/'));
type Button = { accessibilityLabel: string; dataSet?: Record<string, string>; onPress: () => void };
const buttons = new Map<string, Button>();
const children = ({ children }: { children: ReactNode }) => children;
let h: Household;
vi.mock('react', async (load) => {
  const react = await load<typeof import('react')>();
  return { ...react, useState: vi.fn(react.useState), useEffect: vi.fn(react.useEffect) };
});
vi.mock('react-native', () => ({
  View: (props: { children: ReactNode }) => children(props), ScrollView: (props: { children: ReactNode }) => children(props),
  TextInput: () => null, Text: () => null, StyleSheet: { create: Object },
  Pressable: (props: Button) => { buttons.set(props.accessibilityLabel, props); return null; },
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock('react-native-svg', () => ({ default: () => null, Circle: () => null }));
vi.mock('expo-haptics', () => ({}));
vi.mock('expo-constants', () => ({ default: {} }));
vi.mock('@/sync/config', () => ({ PUBLIC_SITE_URL: '' }));
vi.mock('expo-router', () => ({ useLocalSearchParams: () => ({ section: 'account' }), useRouter: () => ({ canGoBack: () => true, back: vi.fn() }) }));
vi.mock('@/store/store', () => ({
  activeHousehold: () => h, ledgerOf: (home: Household) => reduce(home),
  yourGroup: () => h.groups[0], groupOfPerson: () => h.groups[0],
  useStore: (select: (state: unknown) => unknown) => select({ prefs: {}, recent: [{ at: Date.now(), eventId: 'new', label: 'Expense' }] }),
  undo: vi.fn(() => true), restoreRecord: vi.fn(), keepVersion: vi.fn(), putHousehold: vi.fn(), setOpeningBalance: vi.fn(),
}));
vi.mock('@/store/ui', async (load) => ({ ...await load<typeof import('@/store/ui')>(), quietOpens: vi.fn(), showToast: vi.fn() }));
vi.mock('@/sync/runtime', () => ({ unsentCount: () => 0, useSyncStatus: () => ({}) }));
vi.mock('@/features/account/session', () => ({ useSession: () => ({}), useSignInOptions: () => ({}) }));
vi.mock('@/features/onboarding/chrome', () => ({
  Screen: ({ children, footer }: { children: ReactNode; footer: ReactNode }) => createElement(Fragment, null, children, footer),
  ScreenHeader: () => null, Segmented: () => null, Caption: () => null, Label: () => null, Field: () => null, Select: () => null, MiniOrb: () => null,
}));
vi.mock('../money-ui', () => ({ BigAmount: () => null, Keypad: () => null }));
vi.mock('../sheet', () => ({ SheetHead: () => null, SheetScrollView: (props: { children: ReactNode }) => children(props), useSheet: () => ({}) }));
vi.mock('../theme', () => ({ useTheme: () => ({ c: {}, tone: () => ({}) }) }));
vi.mock('../tokens', () => ({ isWeb: true, isAndroid: false, thisDevice: 'this device', fonts: {}, radius: {}, orb: {}, alpha: vi.fn() }));
vi.mock('../icons', () => ({
  House: () => null, Close: () => null, CategoryIcon: () => null, Checks: () => null, CloudOff: () => null,
  Plus: () => null, ChevDown: () => null, People: () => null, Repay: () => null, Search: () => null,
  Apple: () => null, Share: () => null, ChevRight: () => null,
  ArrowUp: () => null, Back: () => null, ArrowRight: () => null, Pencil: () => null, VoidX: () => null, Check: () => null,
}));

beforeEach(() => {
  vi.clearAllMocks();
  buttons.clear();
  h = household([add('food', expense('ari', 1800))]);
});

// Apply the rendered RN Web data attributes and dismiss a real focus controller.
function expectReturn(label: string, target: 'page' | 'opener' | 'fallback') {
  const button = buttons.get(label);
  expect(button, label).toBeDefined();
  const doc = new FocusDocument(), opener = new Control(doc);
  for (const [key, value] of Object.entries(button!.dataSet ?? {})) opener.setAttribute(`data-${key}`, value);
  doc.page.children = [opener];
  opener.focus();
  const close = takeSheetFocus(dom(new Control(doc)), dom(opener));
  close();
  expect(doc.activeElement === (target === 'page' ? doc.page : opener), label).toBe(true);
  expect(button!.dataSet?.['sheet-return'], label).toBe(target === 'page' ? undefined : target === 'fallback' ? 'true' : 'opener');
}

function activate(label: string) {
  expectReturn(label, 'page');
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
  for (const label of ['Edit', 'Void']) {
    expect(buttons.get(label)!.dataSet?.['sheet-no-return']).toBeUndefined();
    expectReturn(label, 'opener');
  }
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

test('opening balance leaves digits to Repay and resumes typing after dismissal', ({ onTestFinished }) => {
  h = household();
  vi.stubGlobal('window', new EventTarget());
  onTestFinished(() => { vi.unstubAllGlobals(); });
  let input = '24';
  const setInput = (update: unknown) => { input = typeof update === 'function' ? update(input) : String(update); };
  for (const value of [true, null, null, null]) vi.mocked(useState).mockReturnValueOnce([value, vi.fn()]);
  vi.mocked(useState).mockReturnValueOnce([input, setInput]);
  vi.mocked(useEffect).mockImplementationOnce((run) => { run(); });
  const digit = (key: string) => Object.assign(new Event('keydown', { cancelable: true }), { key });
  try {
    renderToStaticMarkup(createElement(Opening));
    openSheet({ type: 'repay' });
    const seven = digit('7');
    window.dispatchEvent(seven);
    expect(input).toBe('24');
    expect(seven.defaultPrevented).toBe(false);
  } finally {
    closeSheet();
  }
  window.dispatchEvent(digit('5'));
  expect(input).toBe('245');
});

test('dismissing Repay above Import Create returns to the page', () => {
  const expenses = [['Date', 'What', 'Who', 'Amount'], ['2025-01-03', 'Jam', 'Sky', '30'], ['2025-01-04', 'Cheese', 'Lee', '60']];
  for (const value of ['', null, null, { title: 'Test Tree', expenses }, 'Test Tree']) vi.mocked(useState).mockReturnValueOnce([value, vi.fn()]);
  renderToStaticMarkup(createElement(ImportSheet));
  expectReturn('Create Test Tree', 'page');
  expect(putHousehold).not.toHaveBeenCalled();
});

test.each(['Create household Our place', 'Remove this person', 'Add someone'])('Setup %s stays unmarked by default', (label) => {
  renderToStaticMarkup(createElement(NewHousehold));
  expectReturn(label, 'page');
});

test('Sign out opens a sheet while sharing changes the household directly', () => {
  renderToStaticMarkup(createElement(Settings));
  expectReturn('Sign out', 'opener');
  expectReturn('Share Test home, Move it to your account so others can join', 'page');
});

test('account deletion and even an explicitly opted-in danger CTA always skip return', () => {
  vi.mocked(useState).mockReturnValueOnce([{ pots: [] }, vi.fn()]);
  renderToStaticMarkup(createElement(DeleteAccount));
  renderToStaticMarkup(createElement(CTA, { variant: 'danger', label: 'Danger', sheetReturn: 'fallback', onPress: vi.fn() }));
  for (const label of ['Delete my account. This can’t be undone', 'Danger']) {
    expectReturn(label, 'page');
    expect(buttons.get(label)!.dataSet?.['sheet-no-return']).toBe('true');
  }
});

test('the balance is a fallback and Home, repayment and Add openers opt in individually', () => {
  renderToStaticMarkup(createElement(Bands, { h, balances: reduce(h).balances, hide: false }));
  renderToStaticMarkup(createElement(RecordRow, { h, r: reduce(h).records[0] }));
  renderToStaticMarkup(createElement(WebTopBar));
  for (const re of [/See why$/, /^Record .* paying you/, /^Groceries,/, /^Household:/, /^Repay$/, /^New expense$/, /^Add expense$/]) {
    const label = [...buttons.keys()].find((key) => re.test(key));
    expect(label, String(re)).toBeDefined();
    expectReturn(label!, label!.endsWith('See why') ? 'fallback' : 'opener');
  }
  expectReturn('Settings and account', 'page');
});

test('history and Plan detail links, Add and Flag are safe return targets', () => {
  h.events.push(opening('start', [{ fromGroupId: 'ys', toGroupId: 'aj', amount: 900 }]), settle('paid', 'ys', 'aj', 500));
  renderToStaticMarkup(createElement(HistoryThread, { onSelect: vi.fn() }));
  expectReturn('Add an expense', 'opener');
  renderToStaticMarkup(createElement(PlanContent));
  const links = [...buttons.keys()].filter((label) => label.endsWith('Open details'));
  expect(links).toHaveLength(6);
  for (const label of links) expectReturn(label, 'opener');
  renderToStaticMarkup(createElement(RecordDetail, { recordId: 'paid', variant: 'sheet' }));
  expectReturn('Something’s wrong? Flag it', 'opener');
});
