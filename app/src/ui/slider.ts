import type { KeyboardEvent } from 'react';

/** Arrow keys move one minor unit. The same bounded pair update handles drag and keyboard. */
export function adjustShare(e: Pick<KeyboardEvent, 'key' | 'defaultPrevented' | 'altKey' | 'ctrlKey' | 'metaKey' | 'preventDefault' | 'stopPropagation'>,
  current: number, total: number, move: (share: number) => void) {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey) return;
  let next: number;
  switch (e.key) {
    case 'ArrowRight': case 'ArrowUp': next = current + 1; break;
    case 'ArrowLeft': case 'ArrowDown': next = current - 1; break;
    case 'Home': next = 0; break;
    case 'End': next = total; break;
    case 'Enter':
      // Enter on the handle must not submit the whole sheet.
      e.stopPropagation();
      return;
    default: return;
  }
  e.preventDefault();
  move(Math.min(total, Math.max(0, next)));
}
