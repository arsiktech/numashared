import { vi } from 'vitest';

// An event-capable DOM substitute exercises the production focus controller in Node.
export class Control {
  tabIndex = 0;
  isConnected = true;
  disabled = false;
  hidden = false;
  visibility = 'visible';
  inert = false;
  attributes = new Map<string, string>();
  getAttribute(name: string) { return this.attributes.get(name) ?? null; }
  setAttribute(name: string, value: string) { this.attributes.set(name, value); }
  removeAttribute(name: string) { this.attributes.delete(name); }
  children: Control[] = [];
  constructor(readonly ownerDocument: FocusDocument) {}
  contains(node: unknown): boolean { return node === this || this.children.some((child) => child.contains(node)); }
  querySelectorAll(): Control[] { return this.children.flatMap((child): Control[] => [child, ...child.querySelectorAll()]); }
  matches() { return this.disabled; }
  closest() { return this.hidden; }
  getClientRects() { return this.hidden ? [] : [{}]; }
  focus = vi.fn((_options?: FocusOptions) => {
    if (!this.isConnected || this.disabled || this.hidden || this.visibility === 'hidden') return;
    this.ownerDocument.activeElement = this;
    this.ownerDocument.emit('focusin', { target: this });
  });
}

export class FocusDocument {
  page = new Control(this);
  getElementById(id: string) { return id === 'numa-main' ? this.page : null; }
  activeElement: Control | null = null;
  listeners = new Map<string, Set<(event: unknown) => void>>();
  mutations = new Set<() => void>();
  defaultView = {
    getComputedStyle: (control: Control) => ({ visibility: control.visibility }),
    MutationObserver: class {
      root?: Control;
      constructor(readonly callback: () => void) {}
      observe(root: Control) { this.root = root; root.ownerDocument.mutations.add(this.callback); }
      disconnect() { this.root?.ownerDocument.mutations.delete(this.callback); }
    },
  };
  addEventListener(type: string, callback: (event: unknown) => void) {
    const callbacks = this.listeners.get(type) ?? new Set();
    callbacks.add(callback); this.listeners.set(type, callbacks);
  }
  removeEventListener(type: string, callback: (event: unknown) => void) { this.listeners.get(type)?.delete(callback); }
  emit(type: string, event: unknown) { for (const callback of this.listeners.get(type) ?? []) callback(event); }
  tab(shiftKey = false) {
    const event = { ...escapeEvent('Tab'), shiftKey, ctrlKey: false, altKey: false, metaKey: false };
    this.emit('keydown', event);
    return event;
  }
}

export const dom = (control: Control) => control as unknown as HTMLElement;

export function escapeEvent(key = 'Escape') {
  return {
    key, defaultPrevented: false, isComposing: false,
    preventDefault() { this.defaultPrevented = true; }, stopPropagation: vi.fn(),
  };
}
