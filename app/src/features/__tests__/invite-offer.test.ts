import { beforeEach, describe, expect, test, vi } from 'vitest';

const KEY = vi.hoisted(() => 'numa-shared/invite-offer/v1');
const h = vi.hoisted(() => ({
  disk: new Map<string, string>(), keychain: new Map<string, string>(), failRead: '', diskReading: null as Promise<void> | null, keyReads: 0, writes: 0, failWrite: '', keychainReads: 0, keychainSaving: null as Promise<void> | null, keychainReading: null as Promise<void> | null,
  clipboard: '' as string | Error, reading: null as Promise<void> | null, reads: 0,
  session: null as { accountId: string } | null, onSession: new Set<() => void>(), native: true,
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => {
      if (k === KEY) { h.keyReads++; await h.diskReading; }
      if (k === h.failRead) throw new Error('read failed');
      return h.disk.get(k) ?? null;
    },
    setItem: async (k: string, v: string) => {
      if (k === KEY) h.writes++;
      if (k === h.failWrite) throw new Error('write failed');
      h.disk.set(k, v);
    },
  },
}));
vi.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => { h.keychainReads++; await h.keychainReading; return h.keychain.get(k) ?? null; },
  setItemAsync: async (k: string, v: string) => { await h.keychainSaving; h.keychain.set(k, v); },
}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo', () => ({ requireOptionalNativeModule: () => (h.native ? {} : null) }));
vi.mock('expo-clipboard', () => ({
  getStringAsync: async () => {
    h.reads++;
    await h.reading;
    if (h.clipboard instanceof Error) throw h.clipboard;
    return h.clipboard;
  },
}));
vi.mock('@/sync/auth', () => ({
  currentSession: () => h.session, loadSession: async () => { h.keychainReads++; return h.session; }, 
  subscribeSession: (l: () => void) => { h.onSession.add(l); return () => { h.onSession.delete(l); }; },
}));

import { parseInviteLink } from '../onboarding/inviteLink';
import type * as Offer from '../onboarding/inviteOffer';
import type * as Store from '@/store/store';

const TOKEN = 'Ab3_-'.repeat(8) + 'xyz'; // 43 characters, like a real token
const INVITE = `https://shared.numaworth.com/join/${TOKEN}?code=K7Q4MZ`;

describe('parseInviteLink', () => {
  test.each([
    ['branded link', INVITE, `/join/${TOKEN}?code=K7Q4MZ`],
    ['Convex link', `https://adept-camel-457.convex.site/join/${TOKEN}?code=K7Q4MZ`, `/join/${TOKEN}?code=K7Q4MZ`],
    ['app link', `numashared://join/${TOKEN}?code=K7Q4MZ`, `/join/${TOKEN}?code=K7Q4MZ`],
    ['code as the credential', 'https://shared.numaworth.com/join/k7q4mz', '/join/K7Q4MZ'],
    ['space around it', `  ${INVITE}\n`, `/join/${TOKEN}?code=K7Q4MZ`],
    ['other parameters', `https://shared.numaworth.com/join/${TOKEN}?utm_source=x&code=k7q4mz#top`, `/join/${TOKEN}?code=K7Q4MZ`],
  ])('accepts: %s', (_name, text, link) => { expect(parseInviteLink(text)).toBe(link); });

  test.each([
    ['nothing', ''],
    ['random text', 'milk, eggs, bread'],
    ['a bare code', 'K7Q4MZ'],
    ['text around the link', `Join me: ${INVITE}`],
    ['another host', `https://example.com/join/${TOKEN}?code=K7Q4MZ`],
    ['our host as a prefix', `https://shared.numaworth.com.evil.example/join/${TOKEN}?code=K7Q4MZ`],
    ['our host as the user name', `https://shared.numaworth.com@evil.example/join/${TOKEN}?code=K7Q4MZ`],
    ['our link inside another', `https://evil.example/?u=${INVITE}`],
    ['another Convex site', `https://other-animal-1.convex.site/join/${TOKEN}?code=K7Q4MZ`],
    ['plain http', `http://shared.numaworth.com/join/${TOKEN}?code=K7Q4MZ`],
    ['another scheme', `othershared://join/${TOKEN}?code=K7Q4MZ`],
    ['TestFlight', 'https://testflight.apple.com/join/AbCd12'],
    ['another page', `https://shared.numaworth.com/invite/${TOKEN}?code=K7Q4MZ`],
    ['no credential', 'https://shared.numaworth.com/join/?code=K7Q4MZ'],
    ['a credential too short for a token', `https://shared.numaworth.com/join/${'a'.repeat(31)}?code=K7Q4MZ`],
    ['a credential too long for a token', `https://shared.numaworth.com/join/${'a'.repeat(513)}?code=K7Q4MZ`],
    ['a deeper path', `https://shared.numaworth.com/join/${TOKEN}/more?code=K7Q4MZ`],
    ['a token without its code', `https://shared.numaworth.com/join/${TOKEN}`],
    ['a malformed code', `https://shared.numaworth.com/join/${TOKEN}?code=K7Q`],
  ])('rejects: %s', (_name, text) => { expect(parseInviteLink(text)).toBeNull(); });
});

/** A fresh start of the app over whatever is on the device. */
let offer: typeof Offer;
let store: typeof Store;
const launch = async () => {
  vi.resetModules();
  store = await import('@/store/store');
  offer = await import('../onboarding/inviteOffer');
  await store.hydrate();
  await offer.loadInviteOffer();
};
const signIn = (session: typeof h.session) => { h.session = session; for (const l of h.onSession) l(); };
/** Something slow on the device: pass `wait` to the fake, then call `done`. */
const slow = () => { let done = () => {}; const wait = new Promise<void>((r) => { done = r; }); return { wait, done: () => done() }; };
const settle = () => new Promise((r) => setTimeout(r, 0));
const saved = () => h.disk.has(KEY);

/** What the launch decided, read the way useInviteOffer reads it. */
const visible = () => offer.inviteOfferVisible(store.getState(), !!h.session, offer.inviteOfferHandled());

beforeEach(() => {
  h.disk.clear(); h.keychain.clear(); h.keychainReads = 0; h.keychainSaving = null; h.keychainReading = null; h.reading = null; h.onSession.clear(); h.diskReading = null; h.writes = 0; h.failRead = ''; h.failWrite = ''; h.clipboard = ''; h.reads = 0; h.session = null; h.native = true;
});

describe('when the offer shows', () => {
  test('on a fresh install, again after an unanswered launch, and without reading the clipboard', async () => {
    await launch();
    expect(visible()).toBe(true);
    await launch();
    expect(visible()).toBe(true);
    expect(h.reads).toBe(0);
  });

  test('never again after Not now', async () => {
    await launch();
    await offer.dismissInviteOffer();
    expect(visible()).toBe(false);
    h.keychainReads = 0;
    await launch();
    expect(visible()).toBe(false);
    expect(h.keychainReads).toBe(0);
  });

  test('not while there is a household, and never once the app was launched with one', async () => {
    await launch();
    const id = store.loadSample();
    expect(visible()).toBe(false);
    await store.flushPersistence();
    await launch();
    expect(visible()).toBe(false);
    store.removeHousehold(id);
    expect(visible()).toBe(false);
  });

  // Once the card is gone or Join is open, stopping the app at any moment can't bring the offer back.
  test.each(['Not now', 'a paste'])('when app storage refuses the write, %s finishes only once the Keychain has it', async (how) => {
    await launch();
    h.failWrite = KEY;
    h.clipboard = INVITE;
    const save = slow();
    h.keychainSaving = save.wait;
    const open = vi.fn();
    const answering = how === 'Not now' ? offer.dismissInviteOffer() : offer.pasteInvite(open);
    await settle();
    expect(h.keychain.size).toBe(0);
    expect(visible()).toBe(true);
    expect(open).not.toHaveBeenCalled();
    save.done();
    await answering;
    expect(visible()).toBe(false);
    expect(open).toHaveBeenCalledTimes(how === 'Not now' ? 0 : 1);
    h.failWrite = '';
    await launch();
    expect(visible()).toBe(false);
  });

  // Intended: a "seen it" mark that can't be saved must not keep anyone from joining.
  test.each(['Not now', 'a paste'])('by design, %s still works when nothing can be saved, and the offer may return next launch', async (how) => {
    await launch();
    h.failWrite = KEY;
    h.keychainSaving = Promise.reject(new Error('keychain refused'));
    h.clipboard = INVITE;
    const open = vi.fn();
    await (how === 'Not now' ? offer.dismissInviteOffer() : offer.pasteInvite(open));
    expect(visible()).toBe(false);
    expect(open).toHaveBeenCalledTimes(how === 'Not now' ? 0 : 1);
    await launch();
    expect(visible()).toBe(true);
  });

  test.each(['unreadable', 'damaged'])('not when the saved households are %s', async (how) => {
    await launch();
    store.loadSample();
    await store.flushPersistence();
    const key = 'numa-shared/state/v1';
    if (how === 'unreadable') h.failRead = key; else h.disk.set(key, '{');
    await launch();
    expect(store.getState().households).toHaveLength(0);
    expect(visible()).toBe(false);
  });

  test('a launch that is signed in ends the offer, so signing out later does not show it', async () => {
    h.session = { accountId: 'a' };
    await launch();
    signIn(null);
    expect(visible()).toBe(false);
    expect(saved()).toBe(true);
  });

  test.each(['signing in', 'a household'])('%s during the launch ends the offer for good', async (how) => {
    await launch();
    expect(visible()).toBe(true);
    if (how === 'signing in') { signIn({ accountId: 'a' }); signIn(null); } else store.removeHousehold(store.loadSample());
    expect(visible()).toBe(false);
    await settle();
    expect(saved()).toBe(true);
  });

  test('signing in and out while the launch still waits for the Keychain ends it too', async () => {
    const keychain = slow();
    h.keychainReading = keychain.wait;
    const launching = launch();
    await vi.waitFor(() => expect(h.keychainReads).toBe(2));
    signIn({ accountId: 'a' });
    signIn(null);
    keychain.done();
    await launching;
    expect(visible()).toBe(false);
    expect(saved()).toBe(true);
  });

  // Each is over before the slow answer comes, and must still count in this launch and the next.
  const uses: [string, () => void][] = [
    ['a saved household that is deleted', () => store.removeHousehold(store.getState().households[0].id)],
    ['a sample opened and deleted', () => store.removeHousehold(store.loadSample())],
    ['signing in and out', () => { signIn({ accountId: 'a' }); signIn(null); }],
  ];
  describe.each(['app storage', 'the Keychain'])('while %s is slow', (where) => {
    test.each(uses)('%s ends the offer', async (name, use) => {
      if (name.startsWith('a saved')) {
        await launch();
        store.loadSample();
        await store.flushPersistence();
        h.disk.delete(KEY);
      }
      const disk = slow(), keychain = slow();
      if (where === 'app storage') h.diskReading = disk.wait;
      h.keychainReading = keychain.wait;
      h.keyReads = h.keychainReads = 0;
      const launching = launch();
      await vi.waitFor(() => expect(where === 'app storage' ? h.keyReads : h.keychainReads).toBeGreaterThan(0));
      use();
      disk.done();
      await settle();
      expect(saved()).toBe(true); // already safe if the app is stopped while the Keychain is slow
      keychain.done();
      await launching;
      await store.flushPersistence();
      expect(visible()).toBe(false);
      h.diskReading = h.keychainReading = null;
      await launch();
      expect(visible()).toBe(false);
    });
  });

  test('a launch with a household ends the offer even when the Keychain read fails', async () => {
    await launch();
    store.loadSample();
    await store.flushPersistence();
    h.disk.delete(KEY);
    h.keychainReading = Promise.reject(new Error('keychain refused'));
    await launch();
    expect(saved()).toBe(true);
  });

  test('a launch that finds the offer answered writes nothing and stops watching', async () => {
    await launch();
    store.loadSample();
    await store.flushPersistence();
    h.writes = 0;
    h.onSession.clear();
    await launch();
    store.loadSample();
    signIn({ accountId: 'a' });
    expect(h.writes).toBe(0);
    expect(h.onSession.size).toBe(0);
  });

  test('not in a build without the clipboard module, which keeps its offer for the next build', async () => {
    h.native = false;
    await launch();
    expect(visible()).toBe(false);
    expect(saved()).toBe(false);
  });
});

describe('pasteInvite', () => {
  test('a valid link opens Join once and retires the offer', async () => {
    await launch();
    h.clipboard = INVITE;
    const open = vi.fn();
    expect(await offer.pasteInvite(open)).toBeNull();
    expect(open.mock.calls).toEqual([[`/join/${TOKEN}?code=K7Q4MZ`]]);
    expect(h.reads).toBe(1);
    expect(visible()).toBe(false);
    await launch();
    expect(visible()).toBe(false);
  });

  const newer: [string, () => void][] = [
    ['Not now', () => { void offer.dismissInviteOffer(); }],
    ['leaving Welcome', () => offer.cancelPaste()],
    ['signing in', () => signIn({ accountId: 'a' })],
    ['a household', () => { store.loadSample(); }],
  ];
  test.each(newer)('%s while the clipboard is being read wins over the paste', async (_name, act) => {
    for (const text of [INVITE, 'milk, eggs, bread']) {
      h.disk.clear();
      h.session = null;
      await launch();
      const read = slow();
      h.reading = read.wait;
      h.clipboard = text;
      const open = vi.fn();
      const pasting = offer.pasteInvite(open);
      await settle();
      act();
      read.done();
      expect(await pasting).toBeNull(); // no message either: there is no card to show it on
      expect(open).not.toHaveBeenCalled();
    }
  });
  test.each(newer)('%s while the answer is being saved wins over the paste', async (_name, act) => {
    await launch();
    h.failWrite = KEY;
    const save = slow();
    h.keychainSaving = save.wait;
    h.clipboard = INVITE;
    const open = vi.fn();
    const pasting = offer.pasteInvite(open);
    await settle();
    act();
    save.done();
    expect(await pasting).toBeNull();
    expect(open).not.toHaveBeenCalled();
    expect(visible()).toBe(false);
  });

  test('leaving Welcome before the clipboard answers keeps the offer, and a new paste works', async () => {
    await launch();
    const read = slow();
    h.reading = read.wait;
    h.clipboard = INVITE;
    const old = vi.fn(), open = vi.fn();
    const first = offer.pasteInvite(old);
    await settle();
    offer.cancelPaste();
    expect(visible()).toBe(true);
    const second = offer.pasteInvite(open);
    read.done();
    expect(await Promise.all([first, second])).toEqual([null, null]);
    expect(old).not.toHaveBeenCalled();
    expect(open).toHaveBeenCalledOnce();
  });

  test('a second tap reads the clipboard once and leaves the button off', async () => {
    await launch();
    h.failWrite = KEY;
    const save = slow();
    h.keychainSaving = save.wait;
    h.clipboard = INVITE;
    const open = vi.fn();
    const first = offer.pasteInvite(open);
    await offer.pasteInvite(open);
    await settle();
    expect(offer.inviteOfferBusy()).toBe('paste'); // the second tap didn't turn the button back on
    expect(h.reads).toBe(1);
    save.done();
    await first;
    expect(open).toHaveBeenCalledOnce();
  });

  test('a paste while Not now is saving never reads the clipboard', async () => {
    await launch();
    h.failWrite = KEY;
    const save = slow();
    h.keychainSaving = save.wait;
    h.clipboard = INVITE;
    const open = vi.fn();
    const closing = offer.dismissInviteOffer();
    const pasting = offer.pasteInvite(open);
    await settle();
    expect(visible()).toBe(true); // still on screen, so the button can still be tapped
    expect(h.reads).toBe(0);
    save.done();
    await Promise.all([closing, pasting]);
    expect(open).not.toHaveBeenCalled();
  });

  test('anything else says so, stays put, and can be tried again', async () => {
    await launch();
    const open = vi.fn();
    h.clipboard = 'milk, eggs, bread';
    expect(await offer.pasteInvite(open)).toBe(offer.PASTE_NOT_INVITE);
    h.clipboard = '';
    expect(await offer.pasteInvite(open)).toBe(offer.PASTE_EMPTY);
    h.clipboard = new Error('paste denied');
    expect(await offer.pasteInvite(open)).toBe(offer.PASTE_EMPTY);
    expect(open).not.toHaveBeenCalled();
    expect(visible()).toBe(true);
    expect(saved()).toBe(false);
    h.clipboard = INVITE;
    expect(await offer.pasteInvite(open)).toBeNull();
    expect(open).toHaveBeenCalledOnce();
  });
});
