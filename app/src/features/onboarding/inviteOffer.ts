// The one-time offer on Welcome to paste an invite link. Installing from the App Store loses the
// link that was tapped; the web invite page leaves a copy on the clipboard. The clipboard is read
// only when the person taps Paste.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { useSyncExternalStore } from 'react';
import { couldNotReadSavedState, getState, useStore, type State } from '@/store/store';
import { currentSession, loadSession, subscribeSession } from '@/sync/auth';
import { canReadClipboard, readClipboard } from './clipboard';
import { parseInviteLink, type InviteLink } from './inviteLink';

const KEY = 'numa-shared/invite-offer/v1';
// Used only when app storage refuses the write. Not the first choice: the Keychain outlives the
// app, and a reinstall through a new invite should get the offer again.
const FALLBACK_KEY = 'numa-shared.invite-offer.v1';

// Handled until the device says otherwise, so the offer never flashes up and away.
let handled = true;
/** The answer being saved, from the tap until it is on the device. */
let retiring: Promise<void> | null = null;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const inviteOfferHandled = () => handled;

/** No household on this device, shown, locked or parked for another account. */
const isEmpty = (s: State) => s.households.length === 0 && !s.locked
  && Object.values(s.parked ?? {}).every((list) => list.length === 0);

/**
 * Reads whether the offer was already used or dismissed. Call once at launch, after the store is
 * hydrated, without holding the app back for it: Welcome adds the offer when this finishes.
 * An app that is already in use is past its first launch, so the offer is retired there:
 * signing out or leaving a household later must not bring it up.
 */
export async function loadInviteOffer(): Promise<void> {
  if (!canReadClipboard || couldNotReadSavedState()) return;
  try {
    if (await AsyncStorage.getItem(KEY)) return;
    const [fallback, session] = await Promise.all([SecureStore.getItemAsync(FALLBACK_KEY), loadSession()]);
    if (fallback) return;
    if (session || !isEmpty(getState())) { void retireInviteOffer(); return; }
    handled = false;
    for (const l of listeners) l();
  } catch {
    // Unreadable storage: leave the offer out. Join with an invite is still there.
  }
}

/**
 * The offer was used or dismissed: never show it again. It closes once that is saved, so an app
 * stopped right after it closed can't bring it back.
 */
export function retireInviteOffer(): Promise<void> {
  retiring ??= AsyncStorage.setItem(KEY, 'handled')
    .catch(() => SecureStore.setItemAsync(FALLBACK_KEY, 'handled'))
    .catch(() => {}) // nowhere to save it: close anyway
    .then(() => {
      handled = true;
      for (const l of listeners) l();
    });
  return retiring;
}

export function inviteOfferVisible(s: State, signedIn: boolean, alreadyHandled: boolean): boolean {
  return !alreadyHandled && !signedIn && isEmpty(s);
}

export function useInviteOffer(): boolean {
  const done = useSyncExternalStore(subscribe, inviteOfferHandled, inviteOfferHandled);
  const session = useSyncExternalStore(subscribeSession, currentSession, currentSession);
  return useStore((s) => inviteOfferVisible(s, !!session, done));
}

export const PASTE_EMPTY = 'Nothing was pasted. Copy your invite link, then try again.';
export const PASTE_NOT_INVITE = 'That isn’t a complete Numa Shared invite link. Copy the link from your invite, then try again.';

/**
 * Call from a tap. Opens Join with a valid invite link and retires the offer; otherwise returns
 * the message to show and leaves the offer up for another try.
 */
export async function pasteInvite(open: (link: InviteLink) => void): Promise<string | null> {
  const text = await readClipboard().catch(() => '');
  if (handled || retiring) return null; // dismissed while iOS was still asking
  if (!text.trim()) return PASTE_EMPTY; // also what iOS gives after "Don’t Allow Paste"
  const link = parseInviteLink(text);
  if (!link) return PASTE_NOT_INVITE;
  await retireInviteOffer();
  open(link);
  return null;
}
