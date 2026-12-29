import type { KeyboardEvent } from 'react';
import type { PressableProps } from 'react-native';

// This version of RN Web forwards individual ARIA props but drops accessibilityState.
export function webPressProps({ accessibilityRole: role = 'button', accessibilityState: state, disabled }: PressableProps) {
  return {
    'aria-checked': state?.checked,
    'aria-expanded': state?.expanded,
    'aria-selected': role === 'tab' ? state?.selected : undefined,
    'aria-pressed': role === 'button' ? state?.selected : undefined,
    onKeyDown: !disabled && (role === 'link' || role === 'radio' || role === 'switch') ? activate : undefined,
  };
}

// PressResponder handles buttons and Enter on radios/switches. A router link
// without an href has no browser activation, and a div doesn't handle Space.
function activate(e: KeyboardEvent<HTMLElement>) {
  const el = e.currentTarget;
  if (e.target !== el || e.defaultPrevented || e.nativeEvent.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
  if (el.matches('button, input, a[href], [aria-disabled="true"]')) return;
  if (el.getAttribute('role') === 'link' ? e.key !== 'Enter' : e.key !== ' ') return;
  e.preventDefault();
  if (!e.repeat) el.click();
}
