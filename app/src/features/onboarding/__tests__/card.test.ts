import { beforeEach, expect, test, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';

// The card is called as a function: hooks are stubbed, the offer module is faked.
const h = vi.hoisted(() => ({
  paste: vi.fn(), cancel: vi.fn(), busy: null as null | 'paste' | 'answer', layout: 'phone', setError: vi.fn(), announce: vi.fn(), warn: vi.fn(), push: vi.fn(),
  blur: null as null | (() => void),
}));
vi.mock('react', async (actual) => ({
  ...await actual<typeof import('react')>(), useState: (v: unknown) => [v, h.setError], useCallback: (f: unknown) => f,
}));
vi.mock('react-native', () => ({ View: 'View', ScrollView: 'ScrollView', Linking: {}, AccessibilityInfo: { announceForAccessibilityWithOptions: h.announce } }));
vi.mock('expo-router', () => ({
  useRouter: () => ({ push: h.push }), useFocusEffect: (effect: () => () => void) => { h.blur = effect(); },
}));
vi.mock('@/ui/primitives', () => ({ CTA: 'CTA', Press: 'Press', T: 'T', haptic: { warn: h.warn } }));
vi.mock('@/ui/theme', () => ({ useTheme: () => ({ c: {}, layout: h.layout }) }));
vi.mock('@/ui/tokens', () => ({ fonts: {}, isIOS: true, isWeb: false }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({}) }));
vi.mock('@/store/store', () => ({}));
vi.mock('@/sync/config', () => ({}));
vi.mock('@/ui/icons', () => ({ Lock: 'Lock' }));
vi.mock('../chrome', () => ({ Brand: 'Brand', MiniOrb: 'MiniOrb' }));
vi.mock('../inviteOffer', () => ({
  pasteInvite: h.paste, cancelPaste: h.cancel, dismissInviteOffer: vi.fn(), useInviteOffer: () => true, useInviteOfferBusy: () => h.busy,
}));
import { InviteOfferCard } from '../inviteOfferCard';
import Welcome from '@/app/welcome';

type Button = ReactElement<{ label: string; disabled: boolean; onPress: () => Promise<void> }>;
const button = (type: string) => {
  const card = InviteOfferCard() as ReactElement<{ children: ReactNode[] }>;
  return card.props.children.find((x) => (x as ReactElement)?.type === type) as Button;
};
const pasteButton = () => button('CTA');
beforeEach(() => { vi.clearAllMocks(); h.busy = null; h.blur = null; });

test('a rejected paste is shown, felt and read out by VoiceOver', async () => {
  h.paste.mockResolvedValue('Not an invite.');
  await pasteButton().props.onPress();
  expect(h.setError).toHaveBeenLastCalledWith('Not an invite.');
  expect(h.warn).toHaveBeenCalledOnce();
  expect(h.announce).toHaveBeenCalledWith('Not an invite.', { queue: true });
});

test('a paste that no longer counts ends without a sound', async () => {
  h.paste.mockResolvedValue(null);
  await pasteButton().props.onPress();
  expect(h.warn).not.toHaveBeenCalled();
  expect(h.announce).not.toHaveBeenCalled();
});

test('the card shows that it waits, and Not now works until it is the one being saved', () => {
  const look = () => [pasteButton().props.label, pasteButton().props.disabled, button('Press').props.disabled];
  expect(look()).toEqual(['Paste invite link', false, false]);
  h.busy = 'paste';
  expect(look()).toEqual(['One moment…', true, false]);
  h.busy = 'answer';
  expect(look()).toEqual(['One moment…', true, true]);
});

// Rotating remounts everything below Welcome, the card included. The swap itself needs a browser.
test.each(['phone', 'desk'])('leaving Welcome cancels the paste, and only Welcome does (%s)', (layout) => {
  h.layout = layout;
  InviteOfferCard();
  expect(h.blur).toBeNull();
  Welcome();
  expect(h.cancel).not.toHaveBeenCalled();
  h.blur!();
  expect(h.cancel).toHaveBeenCalledOnce();
});
