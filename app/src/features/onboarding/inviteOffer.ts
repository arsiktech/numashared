// The one-time offer on Welcome to paste an invite link. Installing from the App Store loses the
// link that was tapped; the web invite page leaves a copy on the clipboard. The clipboard is read
// only when the person taps Paste.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as SecureStore from 'expo-secure-store';
import { useSyncExternalStore } from 'react';
import { couldNotReadSavedState, getState, subscribe as subscribeStore, useStore, type State } from '@/store/store';
import { currentSession, loadSession, subscribeSession } from '@/sync/auth';
import { canReadClipboard, readClipboard } from './clipboard';
import { parseInviteLink, type InviteLink } from './inviteLink';

const KEY = 'numa-shared/invite-offer/v1';
// Used only when app storage refuses the write. Not the first choice: the Keychain outlives the
// app, and a reinstall through a new invite should get the offer again.
const FALLBACK_KEY = 'numa-shared.invite-offer.v1';

// Handled until the device says otherwise, so the offer never flashes up and away.
let handled = true;
/** The write that ends the offer, once something has ended it. */
let saving: Promise<void> | null = null;
/** The paste that may still open Join. Anything the person does after it clears this. */
let pasting: object | null = null;
const listeners = new Set<() => void>();
const notify = () => { for (const l of listeners) l(); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const inviteOfferHandled = () => handled;
export const inviteOfferBusy = () => (pasting ? 'paste' : saving ? 'answer' : null);

/** No household on this device, shown, locked or parked for another account. */
const isEmpty = (s: State) => s.households.length === 0 && !s.locked
  && Object.values(s.parked ?? {}).every((list) => list.length === 0);

/**
 * Reads whether the offer was already used or dismissed. Call once at launch, after the store is
 * hydrated, without holding the app back for it: Welcome adds the offer when this finishes.
 * An app in use is past its first launch: signing out or leaving a household later must not bring
 * the offer up.
 */
export async function loadInviteOffer(): Promise<void> {
  if (!canReadClipboard || couldNotReadSavedState()) return;
  // A session or household, even one that goes away again, ends the offer. Watch from the start, but
  // don't write before knowing that the offer is still unanswered.
  let used = false, unanswered = false;
  const watch = () => {
    used ||= !!currentSession() || !isEmpty(getState());
    if (!used || !unanswered) return;
    stop();
    void save();
    close();
  };
  const stops = [subscribeSession(watch), subscribeStore(watch)];
  const stop = () => { for (const s of stops) s(); };
  watch();
  // Unreadable storage leaves the offer out of this launch. Join with an invite is still there.
  let unreadable = false;
  const failed = () => { unreadable = true; return null; };
  if (await AsyncStorage.getItem(KEY).catch(failed)) return stop();
  unanswered = true;
  watch();
  const [fallback] = await Promise.all([SecureStore.getItemAsync(FALLBACK_KEY).catch(failed), loadSession().catch(failed)]);
  if (fallback) return stop();
  watch();
  if (unreadable || saving) return;
  handled = false;
  notify();
}

function save(): Promise<void> {
  saving ??= AsyncStorage.setItem(KEY, 'handled')
    .catch(() => SecureStore.setItemAsync(FALLBACK_KEY, 'handled'))
    .catch(() => {}); // nowhere to save it: the answer still counts for this launch
  return saving;
}

function close() {
  if (handled && !pasting) return;
  handled = true;
  pasting = null;
  notify();
}

/** The person went on to something else: a paste still under way must not open Join or complain. */
export function cancelPaste(): void {
  if (!pasting) return;
  pasting = null;
  notify();
}

/** Not now. Closes once that is saved, so an app stopped right after can't bring the offer back. */
export async function dismissInviteOffer(): Promise<void> {
  pasting = null;
  const saved = save();
  notify();
  await saved;
  close();
}

export function inviteOfferVisible(s: State, signedIn: boolean, alreadyHandled: boolean): boolean {
  return !alreadyHandled && !signedIn && isEmpty(s);
}

export function useInviteOffer(): boolean {
  const done = useSyncExternalStore(subscribe, inviteOfferHandled, inviteOfferHandled);
  const session = useSyncExternalStore(subscribeSession, currentSession, currentSession);
  return useStore((s) => inviteOfferVisible(s, !!session, done));
}

/** A paste or an answer is under way, so the card takes no new paste. */
export const useInviteOfferBusy = () => useSyncExternalStore(subscribe, inviteOfferBusy, inviteOfferBusy);

export const PASTE_EMPTY = 'Nothing was pasted. Copy your invite link, then try again.';
export const PASTE_NOT_INVITE = 'That isn’t a complete Numa Shared invite link. Copy the link from your invite, then try again.';

/**
 * Call from a tap. Opens Join with a valid invite link and ends the offer. Otherwise returns the
 * message to show, and the offer stays for another try. Does nothing if the person has moved on.
 */
export async function pasteInvite(open: (link: InviteLink) => void): Promise<string | null> {
  if (handled || inviteOfferBusy()) return null;
  const mine = pasting = {};
  notify();
  const text = await readClipboard().catch(() => '');
  if (pasting !== mine) return null;
  const link = parseInviteLink(text);
  if (!link) {
    cancelPaste();
    return text.trim() ? PASTE_NOT_INVITE : PASTE_EMPTY; // iOS gives '' after "Don’t Allow Paste"
  }
  await save();
  const current = pasting === mine;
  close(); // saved as used either way
  if (current) open(link);
  return null;
}
