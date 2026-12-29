import type { KeyboardEvent } from 'react';
import { expect, test, vi } from 'vitest';
import { webPressProps } from '../webPress';

test('a held Enter cannot activate a launcher or confirm button again', () => {
  const props = webPressProps({ accessibilityRole: 'button' });
  const activate = vi.fn();
  for (const repeat of [false, true, true]) {
    const event = { key: 'Enter', repeat, preventDefault: vi.fn(), stopPropagation: vi.fn() };
    props.onKeyDownCapture?.(event as unknown as KeyboardEvent<HTMLElement>);
    if (!event.preventDefault.mock.calls.length) activate();
    expect(event.stopPropagation).toHaveBeenCalledTimes(repeat ? 1 : 0);
  }
  expect(activate).toHaveBeenCalledOnce();
});

test('web controls expose false states and distinguish choices from toggle buttons', () => {
  const radio = webPressProps({ accessibilityRole: 'radio', accessibilityState: { checked: false, selected: false } });
  expect(radio['aria-checked']).toBe(false);
  expect(radio['aria-pressed']).toBeUndefined();
  expect(radio['aria-selected']).toBeUndefined();
  expect(webPressProps({ accessibilityRole: 'switch', accessibilityState: { checked: true } })['aria-checked']).toBe(true);
  expect(webPressProps({ accessibilityState: { expanded: false } })['aria-expanded']).toBe(false);
  expect(webPressProps({ accessibilityState: { selected: true } })['aria-pressed']).toBe(true);
  expect(webPressProps({})['aria-pressed']).toBeUndefined();
});

test.each([['switch', ' '], ['radio', ' '], ['link', 'Enter']] as const)('%s activates once for its missing key', (role, key) => {
  const handler = webPressProps({ accessibilityRole: role }).onKeyDown!;
  const el = { getAttribute: () => role, matches: () => false, click: vi.fn() };
  const event = { key, currentTarget: el, target: el, nativeEvent: {}, preventDefault: vi.fn() };
  const send = (props: object) => handler({ ...event, ...props } as unknown as KeyboardEvent<HTMLElement>);
  send({});
  expect(event.preventDefault).toHaveBeenCalledOnce();
  for (const props of [{ repeat: true }, { key: key === ' ' ? 'Enter' : ' ' }, { ctrlKey: true }, { target: {} },
    { nativeEvent: { isComposing: true } }, { defaultPrevented: true }]) send(props);
  expect(el.click).toHaveBeenCalledOnce();
  expect(webPressProps({ accessibilityRole: role, disabled: true }).onKeyDown).toBeUndefined();
});
