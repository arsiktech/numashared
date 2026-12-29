import { expect, test, vi } from 'vitest';
import type { ReactElement } from 'react';
import { Celebrate } from '../celebrate';
import { UndoLane } from '../lane';
import { endCelebrate } from '@/store/ui';

vi.mock('react', async (original) => ({ ...await original<typeof import('react')>(), useRef: () => ({ current: null }), useEffect: vi.fn() }));
vi.mock('react-native', () => ({ View: 'View', StyleSheet: {} }));
vi.mock('react-native-reanimated', () => ({ default: { View: 'AnimatedView', Text: 'AnimatedText' } }));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ bottom: 0 }) }));
vi.mock('@/store/store', () => ({ useStore: () => ({ groups: [] }), activeHousehold: vi.fn(), yourGroup: () => ({ id: 'you' }) }));
vi.mock('@/store/ui', () => ({ endCelebrate: vi.fn() }));
vi.mock('../primitives', () => ({ CTA: 'CTA', T: 'T' }));
vi.mock('../theme', () => ({ useTheme: () => ({ tone: () => ({}), reduceMotion: true, height: 844, width: 390 }) }));
vi.mock('../tokens', () => ({ fonts: {}, isWeb: true }));
vi.mock('../lane', () => ({ UndoLane: vi.fn() }));

test('settling the balance puts the actual Undo lane inside the foreground dialog', () => {
  const view = Celebrate() as ReactElement<{ role: string; children: ReactElement[] }>;
  expect(view.type).toBe('View');
  expect(view.props.role).toBe('dialog');
  const lane = view.props.children.find((child) => child?.type === UndoLane);
  expect(lane?.props).toMatchObject({ onUndone: endCelebrate });
});
