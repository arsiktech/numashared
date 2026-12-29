import { afterEach, expect, test, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { openSheet, closeSheet, useUI } from '@/store/ui';
import { useWebKeys } from '@/features/add/parts';
import { Sheet, useSheet } from '../sheet';
import { Press } from '../primitives';
import { escapeSheet } from '../sheet-focus';

// Render the real context and capture callbacks before dismissal. Leave the animation unfinished.
const { renderToStaticMarkup } = await import(/* @vite-ignore */ ['react-dom', 'server'].join('/'));
const children = ({ children }: { children: ReactNode }) => children;
let press: () => void;
vi.mock('react', async (load) => ({ ...await load<typeof import('react')>(), useEffect: (run: () => void) => run() }));
vi.mock('react-native', () => ({
  View: (props: { children: ReactNode }) => children(props), Platform: { OS: 'web' }, StyleSheet: { create: Object },
  Pressable: (props: { onPress: () => void }) => { press = props.onPress; return null; },
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0 }) }));
vi.mock('react-native-gesture-handler', () => {
  const pan = new Proxy({}, { get: () => () => pan });
  return { Gesture: { Pan: () => pan, Native: vi.fn() }, GestureDetector: (props: { children: ReactNode }) => children(props) };
});
vi.mock('react-native-reanimated', () => ({
  default: { View: (props: { children: ReactNode }) => children(props) }, Easing: { bezier: vi.fn(), in: vi.fn() },
  makeMutable: vi.fn(), useSharedValue: () => ({ value: 0 }), useAnimatedStyle: vi.fn(), useAnimatedReaction: vi.fn(), withTiming: vi.fn(),
}));
vi.mock('react-native-svg', () => ({}));
vi.mock('expo-haptics', () => ({}));
vi.mock('../icons', () => ({}));
vi.mock('../theme', () => ({ useTheme: () => ({ c: {}, width: 390, height: 844 }) }));
vi.mock('../tokens', () => ({ alpha: vi.fn(), isWeb: true, radius: {}, fonts: {} }));
vi.mock('@/store/ids', () => ({}));
vi.mock('@/features/add/draft', () => ({}));

afterEach(() => { closeSheet(); vi.unstubAllGlobals(); });

function open(save: () => void) {
  const keys: ((e: KeyboardEvent) => void)[] = [];
  vi.stubGlobal('window', { addEventListener: (type: string, handler: (e: KeyboardEvent) => void) => {
    if (type === 'keydown') keys.push(handler);
  } });
  let close!: () => void;
  function Form() {
    close = useSheet().close;
    useWebKeys(true, { onEnter: save });
    return createElement(Press, { accessibilityLabel: 'Confirm', onPress: save });
  }
  function Host() {
    const spec = useUI((u) => u.sheets.at(-1)!);
    const props = { spec, label: 'Repay', onClosed: vi.fn(), children: createElement(Form) };
    return createElement(Sheet, props);
  }
  openSheet({ type: 'repay' });
  renderToStaticMarkup(createElement(Host));
  const enter = (repeat = false) => {
    const event = { key: 'Enter', repeat, preventDefault: vi.fn() } as unknown as KeyboardEvent;
    for (const handle of keys) handle(event);
  };
  const escape = () => escapeSheet({ key: 'Escape', defaultPrevented: false, isComposing: false, preventDefault: vi.fn(), stopPropagation: vi.fn() }, close);
  return { enter, escape, confirm: press };
}

test('Escape rejects Enter before the closing animation finishes', () => {
  const save = vi.fn(), form = open(save);
  form.escape(); form.enter();
  expect(save).not.toHaveBeenCalled();
});

test('a focused confirmation cannot fire after Escape, even on key release or click', () => {
  const save = vi.fn(), form = open(save);
  form.escape(); form.confirm();
  expect(save).not.toHaveBeenCalled();
});

test('holding Enter through launch cannot submit, a separate Enter can', () => {
  const save = vi.fn(), form = open(save);
  form.enter(true); form.enter(true);
  expect(save).not.toHaveBeenCalled();
  form.enter();
  expect(save).toHaveBeenCalledOnce();
});

test('a removed sheet cannot commit through stale handlers after a new sheet opens', () => {
  const save = vi.fn(), old = open(save);
  closeSheet();
  const next = open(save);
  old.enter(); old.confirm();
  expect(save).not.toHaveBeenCalled();
  next.confirm();
  expect(save).toHaveBeenCalledOnce();
});

test('only the top sheet can act, even before its parent re-renders', () => {
  const lower = vi.fn(), upper = vi.fn();
  const parent = open(lower), child = open(upper);
  parent.enter(); parent.confirm();
  child.confirm();
  closeSheet();
  expect(lower).not.toHaveBeenCalled();
  expect(upper).toHaveBeenCalledOnce();
  parent.confirm();
  expect(lower).toHaveBeenCalledOnce();
});
