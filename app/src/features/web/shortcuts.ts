/** Keep typing, assistive modifiers and native/browser shortcuts in their own control. */
export function pageKey(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  const target = e.target as HTMLElement | null;
  if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)
    || target.closest?.('[role="dialog"]'))) return;
  return e.key.toLowerCase();
}
