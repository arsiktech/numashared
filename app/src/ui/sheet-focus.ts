import { useEffect, useRef } from 'react';
import type { View } from 'react-native';

// The outer dialog survives the animated panel replacement on web.
const sheets: HTMLElement[] = [];
// Keep the original page and opener even if a replacement mounts before the old sheet unmounts.
let page: { root: HTMLElement | null; opener: HTMLElement | null } | undefined;
export const ownsSheetFocus = (root: HTMLElement) => sheets.at(-1) === root;
const coveredSheets = new Map<HTMLElement, { inert: boolean; hidden: string | null }>();

function restoreSheetAccess(root: HTMLElement) {
  const previous = coveredSheets.get(root);
  if (!previous) return;
  root.inert = previous.inert;
  if (previous.hidden === null) root.removeAttribute('aria-hidden');
  else root.setAttribute('aria-hidden', previous.hidden);
  coveredSheets.delete(root);
}

function cover(root: HTMLElement) {
  if (coveredSheets.has(root)) return;
  coveredSheets.set(root, { inert: root.inert, hidden: root.getAttribute('aria-hidden') });
  root.inert = true;
  root.setAttribute('aria-hidden', 'true');
}

function updateSheetAccess() {
  // Hide the page only after focus has moved into the dialog. Reveal it
  // before returning focus, including when a second sheet replaced the first.
  if (page?.root) {
    if (sheets.length) cover(page.root);
    else restoreSheetAccess(page.root);
  }
  for (const root of sheets) {
    if (ownsSheetFocus(root)) restoreSheetAccess(root);
    else cover(root);
  }
}

/** Escape dismisses a sheet in one step, including from a text field. */
export function escapeSheet(e: Pick<KeyboardEvent, 'key' | 'defaultPrevented' | 'isComposing' | 'preventDefault' | 'stopPropagation'>, close: () => void) {
  if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
  e.preventDefault();
  e.stopPropagation();
  close();
}

/** Only the foreground prompt owns Escape. A removed trigger can remount on cancellation. */
export function useInlineCancel(open: boolean, dismiss: () => void) {
  const row = useRef<View>(null);
  const restore = useRef<HTMLElement | null>(null);
  const cancel = () => {
    restore.current = row.current as unknown as HTMLElement | null;
    dismiss();
  };
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (!open) {
      if (!sheets.length) restore.current?.querySelector<HTMLElement>('[role="button"]')?.focus();
      restore.current = null;
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || sheets.length) return;
      const el = row.current as unknown as HTMLElement | null;
      if (!el?.getClientRects().length || el.closest('[inert],[aria-hidden="true"]')) return;
      escapeSheet(e, cancel);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  return { row, cancel };
}

/** RN Web TextInput stops bubbling before calling onKeyPress. */
export function forwardSheetInputKey(e: {
  nativeEvent: { key: string; isComposing?: boolean; repeat?: boolean };
  isDefaultPrevented: () => boolean;
  preventDefault: () => void;
  stopPropagation: () => void;
}, close: () => void) {
  // RN Web checks preventDefault before calling onSubmitEditing.
  if (e.nativeEvent.key === 'Enter' && e.nativeEvent.repeat) { e.preventDefault(); return; }
  escapeSheet({
    key: e.nativeEvent.key,
    defaultPrevented: e.isDefaultPrevented(),
    isComposing: e.nativeEvent.isComposing ?? false,
    preventDefault: () => e.preventDefault(),
    stopPropagation: () => e.stopPropagation(),
  }, close);
}

function isTabStop(el: HTMLElement) {
  return el.tabIndex >= 0 && !el.matches(':disabled,[aria-disabled="true"]')
    && !el.closest('[hidden],[inert],[aria-hidden="true"]') && el.getClientRects().length > 0
    && el.ownerDocument.defaultView?.getComputedStyle(el).visibility !== 'hidden';
}

function tabStops(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('a[href],button,input,select,textarea,[tabindex],[contenteditable="true"]'))
    .filter(isTabStop);
}

// A shortcut can open a sheet from any focused control, including a one-press save.
function safeReturn(el: HTMLElement) {
  const marker = el.getAttribute('data-sheet-return');
  return (marker === 'opener' || marker === 'true') && el.getAttribute('data-sheet-no-return') !== 'true'
    && el.isConnected && isTabStop(el);
}

/** Keep focus in the foreground sheet and return only to a safe opener. */
export function takeSheetFocus(root: HTMLElement, opener: HTMLElement | null): () => void {
  const doc = root.ownerDocument;
  // A replaced sheet's button is gone. Its cleanup has already focused
  // the original page control, which is the return target for the new sheet.
  if (opener && !opener.isConnected) opener = doc.activeElement as HTMLElement | null;
  if (!sheets.length) page = { root: doc.getElementById('numa-main'), opener };
  let last = root;
  sheets.push(root);
  const focusInside = () => {
    const target = root.contains(last) && safeReturn(last) ? last : root;
    target.focus({ preventScroll: true });
    if (!root.contains(doc.activeElement)) root.focus({ preventScroll: true });
  };
  const onFocus = (e: FocusEvent) => {
    if (!ownsSheetFocus(root)) return;
    if (root.contains(e.target as Node)) last = e.target as HTMLElement;
    else focusInside();
  };
  const onKey = (e: KeyboardEvent) => {
    if (!ownsSheetFocus(root) || e.key !== 'Tab' || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    const stops = tabStops(root);
    const active = doc.activeElement;
    if (!stops.length) {
      e.preventDefault();
      root.focus({ preventScroll: true });
    } else if (!root.contains(active) || (e.shiftKey && (active === stops[0] || active === root)) || (!e.shiftKey && active === stops.at(-1))) {
      e.preventDefault();
      // Ordinary focus lets the browser reveal the destination at browser zoom.
      (e.shiftKey ? stops[stops.length - 1] : stops[0]).focus();
    }
  };
  doc.addEventListener('focusin', onFocus);
  doc.addEventListener('keydown', onKey, true);
  const observer = doc.defaultView?.MutationObserver ? new doc.defaultView.MutationObserver(() => {
    // Blur can update unrelated content before Tab reaches its destination. Reclaim
    // focus only if the previous control actually disappeared.
    if (ownsSheetFocus(root) && !root.contains(doc.activeElement) && (!last.isConnected || !root.contains(last))) focusInside();
  }) : null;
  observer?.observe(root, { childList: true, subtree: true });
  if (root.contains(doc.activeElement)) last = doc.activeElement as HTMLElement;
  else root.focus({ preventScroll: true });
  updateSheetAccess();

  return () => {
    const wasTop = ownsSheetFocus(root);
    doc.removeEventListener('focusin', onFocus);
    doc.removeEventListener('keydown', onKey, true);
    observer?.disconnect();
    const index = sheets.lastIndexOf(root);
    if (index >= 0) sheets.splice(index, 1);
    restoreSheetAccess(root);
    updateSheetAccess();
    if (!wasTop) return;
    const parent = sheets.at(-1);
    const scope = parent ?? page?.root;
    if (!parent) { opener = page?.opener ?? null; page = undefined; }
    if (!scope) return;
    if (opener && scope.contains(opener) && safeReturn(opener)) {
      opener.focus({ preventScroll: true });
      if (doc.activeElement === opener) return;
    }
    // An armed confirmation gets its Cancel button. A vanished repayment gets the balance.
    const fallback = Array.from(scope.querySelectorAll<HTMLElement>('[data-sheet-return="true"]'))
      .find((el) => el.getAttribute('data-sheet-return') === 'true' && safeReturn(el));
    fallback?.focus({ preventScroll: true });
    if (!fallback || doc.activeElement !== fallback) scope.focus({ preventScroll: true });
  };
}
