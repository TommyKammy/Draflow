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

/** Elements stand for the same thing when their tag and key (`data-focus`, `data-pointer`) match. */
function same(a: Node, b: Node): boolean {
  if (a.nodeType !== b.nodeType) return false;
  if (!(a instanceof Element) || !(b instanceof Element)) return true;
  return (
    a.tagName === b.tagName &&
    a.getAttribute('data-focus') === b.getAttribute('data-focus') &&
    a.getAttribute('data-pointer') === b.getAttribute('data-pointer')
  );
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
  for (const name of from.getAttributeNames()) if (!to.hasAttribute(name)) from.removeAttribute(name);
  for (const name of to.getAttributeNames()) {
    const value = to.getAttribute(name)!;
    if (from.getAttribute(name) !== value) from.setAttribute(name, value);
  }
  const before = [...from.childNodes];
  const after = [...to.childNodes];
  after.forEach((child, index) => {
    const current = before[index];
    if (current && same(current, child)) morph(current, child);
    else if (current) from.replaceChild(child, current);
    else from.appendChild(child);
  });
  for (const extra of before.slice(after.length)) extra.remove();
  // What a control shows is its state, not an attribute.
  if (from instanceof HTMLInputElement || from instanceof HTMLTextAreaElement || from instanceof HTMLSelectElement) {
    const value = (to as HTMLInputElement).value;
    if (from.value !== value) from.value = value;
  }
}
