import { beforeEach, expect, test, vi } from 'vitest';
import type { ReactElement, ReactNode } from 'react';

// The card is called as a function: hooks are stubbed, the offer module is faked.
const h = vi.hoisted(() => ({
  paste: vi.fn(), cancel: vi.fn(), busy: false, setError: vi.fn(), announce: vi.fn(), warn: vi.fn(), push: vi.fn(),
  blur: null as null | (() => void),
}));
vi.mock('react', async (actual) => ({
  ...await actual<typeof import('react')>(), useState: (v: unknown) => [v, h.setError], useCallback: (f: unknown) => f,
}));
vi.mock('react-native', () => ({ View: 'View', AccessibilityInfo: { announceForAccessibilityWithOptions: h.announce } }));
vi.mock('expo-router', () => ({
  useRouter: () => ({ push: h.push }), useFocusEffect: (effect: () => () => void) => { h.blur = effect(); },
}));
vi.mock('@/ui/primitives', () => ({ CTA: 'CTA', Press: 'Press', T: 'T', haptic: { warn: h.warn } }));
vi.mock('@/ui/theme', () => ({ useTheme: () => ({ c: {} }) }));
vi.mock('@/ui/tokens', () => ({ fonts: {}, isIOS: true }));
vi.mock('../inviteOffer', () => ({
  pasteInvite: h.paste, cancelPaste: h.cancel, dismissInviteOffer: vi.fn(), useInviteOfferBusy: () => h.busy,
}));
import { InviteOfferCard } from '../inviteOfferCard';

type Button = ReactElement<{ disabled: boolean; onPress: () => Promise<void> }>;
const pasteButton = () => {
  const card = InviteOfferCard() as ReactElement<{ children: ReactNode[] }>;
  return card.props.children.find((x) => (x as ReactElement)?.type === 'CTA') as Button;
};
beforeEach(() => { vi.clearAllMocks(); h.busy = false; });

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

test('the button follows the offer, not its own state, and leaving Welcome cancels the paste', () => {
  h.busy = true;
  expect(pasteButton().props.disabled).toBe(true);
  expect(h.cancel).not.toHaveBeenCalled();
  h.blur!();
  expect(h.cancel).toHaveBeenCalledOnce();
});
