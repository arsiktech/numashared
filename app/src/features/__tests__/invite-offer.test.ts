import { beforeEach, describe, expect, test, vi } from 'vitest';

const h = vi.hoisted(() => ({
  disk: new Map<string, string>(), keychain: new Map<string, string>(), failRead: '', failWrite: '', keychainReads: 0, keychainSaving: null as Promise<void> | null, clipboard: '' as string | Error, reads: 0,
  session: null as { accountId: string } | null, native: true,
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => {
      if (k === h.failRead) throw new Error('read failed');
      return h.disk.get(k) ?? null;
    },
    setItem: async (k: string, v: string) => {
      if (k === h.failWrite) throw new Error('write failed');
      h.disk.set(k, v);
    },
  },
}));
vi.mock('expo-secure-store', () => ({
  getItemAsync: async (k: string) => { h.keychainReads++; return h.keychain.get(k) ?? null; },
  setItemAsync: async (k: string, v: string) => { await h.keychainSaving; h.keychain.set(k, v); },
}));
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo', () => ({ requireOptionalNativeModule: () => (h.native ? {} : null) }));
vi.mock('expo-clipboard', () => ({
  getStringAsync: async () => {
    h.reads++;
    if (h.clipboard instanceof Error) throw h.clipboard;
    return h.clipboard;
  },
}));
vi.mock('@/sync/auth', () => ({
  currentSession: () => h.session, loadSession: async () => { h.keychainReads++; return h.session; }, subscribeSession: () => () => {},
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
    ['our host as the user name', `https://shared.numaworth.com@evil.example/join/${TOKEN}`],
    ['our link inside another', `https://evil.example/?u=${INVITE}`],
    ['another Convex site', `https://other-animal-1.convex.site/join/${TOKEN}`],
    ['plain http', `http://shared.numaworth.com/join/${TOKEN}`],
    ['another scheme', `othershared://join/${TOKEN}`],
    ['TestFlight', 'https://testflight.apple.com/join/AbCd1234'],
    ['another page', 'https://shared.numaworth.com/privacy'],
    ['no credential', 'https://shared.numaworth.com/join/'],
    ['a credential too short for a token', 'https://shared.numaworth.com/join/abc-123'],
    ['a credential too long for a token', `https://shared.numaworth.com/join/${'a'.repeat(513)}`],
    ['a deeper path', `https://shared.numaworth.com/join/${TOKEN}/more`],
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
const KEY = 'numa-shared/invite-offer/v1';
const saved = () => h.disk.has(KEY);

/** What the launch decided, read the way useInviteOffer reads it. */
const visible = () => offer.inviteOfferVisible(store.getState(), !!h.session, offer.inviteOfferHandled());

beforeEach(() => {
  h.disk.clear(); h.keychain.clear(); h.keychainReads = 0; h.keychainSaving = null; h.failRead = ''; h.failWrite = ''; h.clipboard = ''; h.reads = 0; h.session = null; h.native = true;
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
    await offer.retireInviteOffer();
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
    let save = () => {};
    h.keychainSaving = new Promise((done) => { save = done; });
    const open = vi.fn();
    const answering = how === 'Not now' ? offer.retireInviteOffer() : offer.pasteInvite(open);
    await new Promise((done) => setTimeout(done, 0));
    expect(h.keychain.size).toBe(0);
    expect(visible()).toBe(true);
    expect(open).not.toHaveBeenCalled();
    save();
    await answering;
    expect(visible()).toBe(false);
    expect(open).toHaveBeenCalledTimes(how === 'Not now' ? 0 : 1);
    h.failWrite = '';
    await launch();
    expect(visible()).toBe(false);
  });

  test('closes even when nothing can be saved', async () => {
    await launch();
    h.failWrite = KEY;
    h.keychainSaving = Promise.reject(new Error('keychain refused'));
    await offer.retireInviteOffer();
    expect(visible()).toBe(false);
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

  test('not when signed in', async () => {
    h.session = { accountId: 'a' };
    await launch();
    expect(visible()).toBe(false);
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

  test('a paste that arrives after Not now opens nothing', async () => {
    await launch();
    h.clipboard = INVITE;
    const open = vi.fn();
    const pasting = offer.pasteInvite(open);
    void offer.retireInviteOffer(); // still saving when the paste arrives
    expect(await pasting).toBeNull();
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
