import { beforeEach, expect, test, vi } from 'vitest';
import type { ReactElement } from 'react';
import { SyncLine } from '../syncline';

const app = vi.hoisted(() => ({
  household: { id: 'bay', events: [{}], sync: undefined as object | undefined },
  status: { signedIn: true, connected: false, throttled: '' }, retry: vi.fn(),
}));
vi.mock('react', async (original) => ({ ...await original<typeof import('react')>(), useState: () => [0], useEffect: vi.fn() }));
vi.mock('react-native', () => ({ View: 'View' }));
vi.mock('@/store/store', () => ({ useStore: () => [] }));
vi.mock('@/ui/icons', () => ({ Checks: 'Checks', Clock: 'Clock', CloudOff: 'CloudOff', Warn: 'Warn' }));
vi.mock('@/ui/primitives', () => ({ T: 'Text', Press: 'Button' }));
vi.mock('@/ui/theme', () => ({ useTheme: () => ({ c: {} }) }));
vi.mock('@/ui/tokens', () => ({ fonts: {}, thisDevice: 'this browser' }));
vi.mock('@/sync/runtime', () => ({ useSyncStatus: () => app.status, online: { retry: app.retry } }));
vi.mock('../../account/session', () => ({ explainFailure: () => 'No connection.' }));
vi.mock('../../hooks', () => ({ useHousehold: () => ({ h: app.household }) }));

beforeEach(() => {
  app.household.events = [{}];
  app.status = { signedIn: true, connected: false, throttled: '' };
});

function render(sync?: object) {
  app.household.sync = sync;
  const view = SyncLine() as ReactElement<{ children: ReactElement<{ accessibilityLabel?: string; onPress?: () => void }>[] }>;
  return view.props.children;
}

test('the sync line distinguishes local saves, queued offline work and read-only copies', () => {
  expect(JSON.stringify(render())).toContain('Saved on this device');
  expect(JSON.stringify(render({}))).toContain('Offline · 1 change waiting to send');
  expect(JSON.stringify(render({ frozen: true }))).toContain('Read-only history');
});

test('retry identifies the failure, avoids dismissing a rejection and targets this household', () => {
  const [retry, rejected] = render({ paused: { code: 'NETWORK_UNAVAILABLE' }, rejected: [{ label: 'Water' }] });
  expect(retry.props.accessibilityLabel).toContain('No connection. Retry sync');
  expect(rejected.props.accessibilityLabel).toMatch(/Water.*Check the history.*Dismiss/);
  retry.props.onPress!();
  expect(app.retry).toHaveBeenCalledWith(app.household);
});

test('shared households distinguish signed-out, sending, throttled and up-to-date copies', () => {
  app.status.signedIn = false;
  expect(JSON.stringify(render({}))).toContain('Signed out');
  app.status.signedIn = app.status.connected = true;
  expect(JSON.stringify(render({}))).toContain('Sending');
  app.status.throttled = 'bay';
  expect(JSON.stringify(render({}))).toContain('left to upload');
  app.household.events = [];
  expect(JSON.stringify(render({}))).toContain('Shared · connected');
  app.status.connected = false;
  expect(JSON.stringify(render({}))).toContain('Offline · showing the last saved balance');
});
