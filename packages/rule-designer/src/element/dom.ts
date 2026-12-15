/** Small DOM helpers for the designer: building elements, and patching the shown tree in place. */

export type Child = Node | string | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string | boolean | undefined> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value !== undefined && value !== false) element.setAttribute(name, value === true ? '' : value);
  }
  for (const child of children) if (child !== undefined && child !== false) element.append(child);
  return element;
}

const KEYS = ['data-focus', 'data-pointer', 'data-slot'] as const;

/** An element's key: what it stands for (`data-focus`, `data-pointer`) or its place (`data-slot`). */
function key(node: Node): string | undefined {
  if (!(node instanceof Element)) return undefined;
  const parts = KEYS.map((name) => node.getAttribute(name));
  return parts.every((part) => part === null) ? undefined : parts.join('\u0000');
}

/** Nodes stand for the same thing when their type, tag and key match. */
function same(a: Node, b: Node): boolean {
  if (a.nodeType !== b.nodeType) return false;
  if (!(a instanceof Element) || !(b instanceof Element)) return true;
  return a.tagName === b.tagName && key(a) === key(b);
}

/**
 * Makes `from` (on screen) look like `to` (just built), keeping every element that stands
 * for the same thing. An edit re-renders the whole designer; patching instead of replacing
 * keeps focus where it is and lets a click that started before the edit land, since the
 * element under the pointer stays the same element.
 */
export function morph(from: Node, to: Node): void {
  if (!(from instanceof Element) || !(to instanceof Element)) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
    return;
  }
  // An unchanged row is represented by a placeholder at the same list index.
  if (to.hasAttribute('data-retain')) return;
  for (const name of from.getAttributeNames()) if (!to.hasAttribute(name)) from.removeAttribute(name);
  for (const name of to.getAttributeNames()) {
    const value = to.getAttribute(name)!;
    if (from.getAttribute(name) !== value) from.setAttribute(name, value);
  }
  // What a control shows is its state, not an attribute. It is read before the children are
  // matched: an option that is new is moved out of `to`, and a select left without its
  // selected option would report another one.
  const control = from instanceof HTMLInputElement || from instanceof HTMLTextAreaElement || from instanceof HTMLSelectElement;
  const value = control ? (to as HTMLInputElement).value : undefined;
  // Children are matched in order. A keyed child that is further on (an issue list was
  // removed before it) is kept, and what lies between is removed; one that is not there (an
  // issue list was inserted) is inserted. Kept elements are never moved: moving one would
  // take the focus off it, or the click off a button being pressed.
  const after = [...to.childNodes];
  let index = 0;
  for (const child of after) {
    const current: ChildNode | undefined = from.childNodes[index];
    let match = current && same(current, child) ? current : undefined;
    if (!match && current && key(child) !== undefined) {
      const later = [...from.childNodes].slice(index + 1).find((node) => same(node, child));
      if (later) {
        while (from.childNodes[index] !== later) from.childNodes[index]!.remove();
        match = later;
      }
    }
    if (match) morph(match, child);
    else from.insertBefore(child, current ?? null);
    index++;
  }
  while (from.childNodes.length > after.length) from.lastChild!.remove();
  if (value !== undefined && (from as HTMLInputElement).value !== value) (from as HTMLInputElement).value = value;
}
