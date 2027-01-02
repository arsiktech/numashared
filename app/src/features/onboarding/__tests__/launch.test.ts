import { expect, test, vi } from 'vitest';

// RootLayout runs for real with React's hooks stubbed: effects run once, state is recorded.
const h = vi.hoisted(() => ({ effects: [] as (() => unknown)[], setters: [] as ReturnType<typeof vi.fn>[], sync: vi.fn(), offer: vi.fn() }));
vi.mock('react', async (actual) => ({
  ...await actual<typeof import('react')>(),
  useEffect: (effect: () => unknown) => { h.effects.push(effect); },
  useState: (value: unknown) => { const set = vi.fn(); h.setters.push(set); return [value, set]; },
}));
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('@/polyfills', () => ({}));
vi.mock('expo-router', () => ({ Stack: 'Stack' }));
vi.mock('expo-splash-screen', () => ({ preventAutoHideAsync: async () => {}, hideAsync: async () => {} }));
vi.mock('expo-font', () => ({ useFonts: () => [true, null] }));
vi.mock('expo-status-bar', () => ({ StatusBar: 'StatusBar', setStatusBarStyle: () => {} }));
vi.mock('react-native-reanimated', () => ({ default: { View: 'View' } }));
vi.mock('react-native-gesture-handler', () => ({ GestureHandlerRootView: 'View' }));
vi.mock('react-native-safe-area-context', () => ({ SafeAreaProvider: 'View' }));
vi.mock('@/store/store', () => ({ hydrate: async () => {} }));
vi.mock('@/sync/runtime', () => ({ startSyncRuntime: h.sync }));
vi.mock('@/features/onboarding/inviteOffer', () => ({ loadInviteOffer: h.offer }));
vi.mock('@/ui/theme', () => ({ ThemeProvider: 'View' }));
vi.mock('@/ui/cyrillicFaces', () => ({ installCyrillicFaces: async () => {} }));
vi.mock('@/ui/tokens', () => ({ fontFiles: {}, isWeb: false }));
vi.mock('@/sheets/host', () => ({ SheetHost: 'View' }));
vi.mock('@/ui/sheet', () => ({ sheetBackdrop: { value: 0 } }));
vi.mock('@/ui/lane', () => ({ UndoLane: 'View' }));
vi.mock('@/ui/celebrate', () => ({ Celebrate: 'View', Toast: 'View' }));
vi.mock('@/features/feedback/button', () => ({ FeedbackButton: 'View' }));

test('the app opens and starts syncing while the invite offer is still reading the device', async () => {
  h.offer.mockReturnValue(new Promise(() => {})); // a Keychain that never answers
  const { default: RootLayout } = await import('@/app/_layout');
  RootLayout();
  for (const effect of h.effects) effect();
  await new Promise((r) => setTimeout(r, 0));
  expect(h.offer).toHaveBeenCalledOnce();
  expect(h.sync).toHaveBeenCalledOnce();
  expect(h.setters[0]).toHaveBeenCalledWith(true);
});
