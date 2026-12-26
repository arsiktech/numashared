import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

// Runs the calculator's page script against the few DOM calls it makes. A <select> behaves as in a
// browser: rebuilding its options selects the first one, and an unknown value selects nothing.
class FakeElement {
  attributes: Record<string, string> = {};
  nodes: (FakeElement | string)[] = [];
  parentNode: FakeElement | null = null;
  listeners: Record<string, (() => void)[]> = {};
  hidden = false;
  disabled = false;
  private typed = "";
  private picked = -1;

  constructor(readonly tag: string, attributes: Record<string, string> = {}, ...nodes: (FakeElement | string)[]) {
    for (const [name, value] of Object.entries(attributes)) this.setAttribute(name, value);
    this.append(...nodes);
  }

  get children(): FakeElement[] {
    return this.nodes.filter((node): node is FakeElement => node instanceof FakeElement);
  }
  get options(): FakeElement[] { return this.children; }
  get lastElementChild(): FakeElement | null { return this.children.at(-1) ?? null; }
  get nextElementSibling(): FakeElement | null { return this.sibling(1); }
  get previousElementSibling(): FakeElement | null { return this.sibling(-1); }
  private sibling(step: number): FakeElement | null {
    const all = this.parentNode?.children ?? [];
    return all[all.indexOf(this) + step] ?? null;
  }

  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
    if (name === "value") this.typed = value;
  }
  getAttribute(name: string) { return this.attributes[name] ?? null; }

  append(...nodes: (FakeElement | string)[]) {
    for (const node of nodes) {
      if (node instanceof FakeElement) node.parentNode = this;
      this.nodes.push(node);
    }
    if (this.tag === "select" && this.picked < 0 && this.children.length) this.picked = 0;
  }
  replaceChildren(...nodes: (FakeElement | string)[]) {
    this.nodes = [];
    this.picked = -1;
    this.append(...nodes);
  }
  remove() {
    const parent = this.parentNode;
    if (parent) parent.nodes = parent.nodes.filter((node) => node !== this);
  }

  get value(): string {
    if (this.tag === "select") return this.options[this.picked]?.getAttribute("value") ?? "";
    if (this.tag === "option") return this.getAttribute("value") ?? "";
    return this.typed;
  }
  set value(next: string) {
    if (this.tag === "select") this.picked = this.options.findIndex((option) => option.value === next);
    else this.typed = next;
  }
  get textContent(): string {
    return this.nodes.map((node) => typeof node === "string" ? node : node.textContent).join("");
  }
  set textContent(next: string) { this.nodes = [next]; }
  get text() { return this.textContent; }

  // Only "tag" and "[attribute]" selectors are used.
  querySelector(selector: string): FakeElement | null {
    for (const child of this.children) {
      const hit = selector.startsWith("[") ? selector.slice(1, -1) in child.attributes : child.tag === selector;
      const found = hit ? child : child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
  addEventListener(type: string, listener: () => void) { (this.listeners[type] ??= []).push(listener); }
  fire(type: string) {
    for (let node: FakeElement | null = this; node; node = node.parentNode) {
      for (const listener of node.listeners[type] ?? []) listener();
    }
  }
  focus() {}
}

let page: FakeElement;
const find = (selector: string, within: FakeElement = page) => within.querySelector(selector)!;
const people = () => find("[data-people]").children;
const cost = (index: number) => find("[data-costs]").children[index];
const payer = (index = 0) => find("[data-payer]", cost(index));
const error = () => find("[data-error]").textContent;
const result = () => find("[data-result]").textContent;

function type(field: FakeElement, text: string) {
  field.value = text;
  field.fire("input");
}
const rename = (index: number, name: string) => type(find("[data-name]", people()[index]), name);
const removePerson = (index: number) => find("button", people()[index]).fire("click");
const addPerson = () => find("[data-add-person]").fire("click");
function choosePayer(label: string, index = 0) {
  payer(index).value = payer(index).options.find((option) => option.text === label)!.value;
  payer(index).fire("change");
}

beforeEach(async () => {
  const body = new FakeElement("div", {}, new FakeElement("div", { "data-calc": "" },
    new FakeElement("div", { "data-people": "" }),
    new FakeElement("button", { "data-add-person": "" }),
    new FakeElement("select", { "data-currency": "" }, new FakeElement("option", { value: "€" }, "€ Euro")),
    new FakeElement("div", { "data-costs": "" }),
    new FakeElement("button", { "data-add-cost": "" }),
    new FakeElement("div", { "data-result": "" }),
    new FakeElement("p", { "data-error": "" }),
  ));
  page = body;
  vi.stubGlobal("document", {
    readyState: "complete",
    createElement: (tag: string) => new FakeElement(tag),
    querySelector: (selector: string) => body.querySelector(selector),
    addEventListener: () => {},
  });
  vi.resetModules();
  const script = "../web-home/split-calculator.js";
  await import(/* @vite-ignore */ script);
});

afterEach(() => vi.unstubAllGlobals());

/** Ada, Bea, Cy and Dee; Bea paid 90 and is then removed. */
function removeThePayer() {
  addPerson();
  addPerson();
  ["Ada", "Bea", "Cy", "Dee"].forEach((name, index) => rename(index, name));
  type(find("[data-amount]", cost(0)), "90");
  choosePayer("Bea");
  expect(result()).toContain("Ada pays Bea€22.50");
  removePerson(1);
}

function expectStillUnpaid() {
  expect(payer().value).toBe("");
  expect(payer().getAttribute("aria-invalid")).toBe("true");
  expect(error()).toBe("Choose who paid each expense.");
  expect(result()).toBe("");
}

describe("split calculator page: a removed payer", () => {
  test.each([
    ["renaming another person", () => rename(1, "Cyril")],
    ["adding a person", () => addPerson()],
    ["removing another person", () => removePerson(2)],
  ])("is not replaced by %s", (_name, change) => {
    removeThePayer();
    expectStillUnpaid();
    change();
    expectStillUnpaid();
  });

  test("shows results again only once someone is chosen", () => {
    removeThePayer();
    rename(1, "Cyril");
    choosePayer("Cyril");
    expect(error()).toBe("");
    expect(result()).toContain("Ada pays Cyril€30.00");
  });

  test("does not stop a new expense from starting with the first person", () => {
    removeThePayer();
    find("[data-add-cost]").fire("click");
    expect(payer(1).value).toBe(people()[0].getAttribute("data-id"));
  });
});

describe("split calculator page: names", () => {
  test.each([
    ["the same name", "Alex", "Alex"],
    ["only case and spacing apart", "Alex  Lee", "alex lee "],
    ["the default name of another row", "Person 2", ""],
  ])("refuses %s until each is different", (_name, first, second) => {
    rename(0, first);
    rename(1, second);
    type(find("[data-amount]", cost(0)), "90");
    expect(error()).toBe("Give each person or group a different name.");
    expect(result()).toBe("");
    for (const row of people()) expect(find("[data-name]", row).getAttribute("aria-invalid")).toBe("true");

    rename(1, "Sam");
    expect(error()).toBe("");
    expect(result()).toContain("Sam pays");
    for (const row of people()) expect(find("[data-name]", row).getAttribute("aria-invalid")).toBe("false");
  });
});
