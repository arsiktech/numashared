import { expect, test } from 'vitest';
import { pageKey } from '../shortcuts';

test('history shortcuts work on the page and never consume typed or modified keys', () => {
  for (const key of ['E', 'n', 'R', '/', 'Escape']) {
    const event = { key, target: { tagName: 'BUTTON' } };
    expect(pageKey(event as unknown as KeyboardEvent)).toBe(key.toLowerCase());
    for (const props of [{ target: { tagName: 'INPUT' } }, { target: { tagName: 'TEXTAREA' } }, { target: { isContentEditable: true } },
      { target: { tagName: 'SELECT' } }, { target: { tagName: 'BUTTON', closest: (s: string) => s === '[role="dialog"]' } },
      { ctrlKey: true }, { metaKey: true }, { altKey: true }, { isComposing: true }, { repeat: true }, { defaultPrevented: true }]) {
      expect(pageKey({ ...event, ...props } as unknown as KeyboardEvent)).toBeUndefined();
    }
  }
});
