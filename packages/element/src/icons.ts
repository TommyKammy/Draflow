const svgNS = 'http://www.w3.org/2000/svg';

// Stroke icons on a 24px grid. Each entry is a list of shapes: a path `d`, or `c:cx,cy,r` for a circle.
const shapes: Record<string, string[]> = {
  play: ['c:12,12,9', 'M10 8l6 4-6 4z'],
  run: ['M7 5l12 7-12 7z'],
  stop: ['M7 7h10v10H7z'],
  edit: ['M4 20h4L19 9l-4-4L4 16z', 'M13 7l4 4'],
  filter: ['M4 5h16l-6 8v6l-4-2v-4z'],
  'git-branch': ['c:6,6,2', 'c:6,18,2', 'c:18,8,2', 'M6 8v8', 'M18 10a6 6 0 0 1-6 6H8'],
  'git-merge': ['c:6,6,2', 'c:18,18,2', 'M6 8v2a6 6 0 0 0 6 6h4'],
  globe: ['c:12,12,9', 'M3 12h18', 'M12 3a14 14 0 0 1 0 18', 'M12 3a14 14 0 0 0 0 18'],
  minus: ['M5 12h14'],
  plus: ['M12 5v14', 'M5 12h14'],
  bolt: ['M13 3L5 14h6l-1 7 8-11h-6z'],
  flow: ['M4 7h11l-3-3', 'M20 17H9l3 3'],
  transform: ['M4 12h6l4-6h6', 'M10 12l4 6h6'],
  person: ['c:12,8,4', 'M4 21a8 8 0 0 1 16 0'],
  box: ['M4 6h16v12H4z'],
  undo: ['M9 14L4 9l5-5', 'M4 9h10a6 6 0 0 1 0 12h-3'],
  redo: ['M15 14l5-5-5-5', 'M20 9H10a6 6 0 0 0 0 12h3'],
  search: ['c:11,11,7', 'M20 20l-3.5-3.5'],
  history: ['M3 12a9 9 0 1 0 3-6.7L3 8', 'M3 3v5h5', 'M12 7v5l3 2'],
  link: ['M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1', 'M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1'],
  note: ['M5 4h14v10l-6 6H5z', 'M13 20v-6h6'],
  group: ['M3 7V4h3', 'M18 4h3v3', 'M21 17v3h-3', 'M6 20H3v-3', 'M10 4h4', 'M10 20h4', 'M3 10v4', 'M21 10v4'],
  tidy: ['M3 4h7v6H3z', 'M14 4h7v6h-7z', 'M8.5 14h7v6h-7z'],
  trash: ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 13h10l1-13', 'M9 7V4h6v3'],
  fit: ['M4 9V4h5', 'M20 9V4h-5', 'M4 15v5h5', 'M20 15v5h-5'],
  open: ['M14 4h6v6', 'M20 4l-9 9', 'M18 14v5H5V6h5'],
  previous: ['M5 5v14', 'M19 5l-9 7 9 7z'],
  copy: ['M9 9h11v11H9z', 'M15 9V4H4v11h5'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  chevron: ['M9 6l6 6-6 6'],
  'chevron-left': ['M15 6l-6 6 6 6'],
};

/** Fallback icon for a node type without one, by `meta.category`. */
const categoryIcons: Record<string, string> = {
  trigger: 'bolt', flow: 'flow', transform: 'transform', network: 'globe', human: 'person', core: 'box',
};

export function icon(name: string, filled = false) {
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', filled ? 'icon filled' : 'icon');
  for (const shape of Object.hasOwn(shapes, name) ? shapes[name]! : shapes.box!) {
    if (shape.startsWith('c:')) {
      const [cx, cy, r] = shape.slice(2).split(',');
      const circle = document.createElementNS(svgNS, 'circle');
      circle.setAttribute('cx', cx!); circle.setAttribute('cy', cy!); circle.setAttribute('r', r!);
      svg.append(circle);
    } else {
      const path = document.createElementNS(svgNS, 'path');
      path.setAttribute('d', shape);
      svg.append(path);
    }
  }
  return svg;
}

export function nodeIcon(name: string | undefined, category: string) {
  // Own-property checks so names like `constructor` fall back instead of resolving to Object.prototype.
  if (name && Object.hasOwn(shapes, name)) return icon(name);
  return icon(Object.hasOwn(categoryIcons, category) ? categoryIcons[category]! : 'box');
}

/**
 * Gives a toolbar button an icon and a label. `iconOnly` keeps the label for assistive
 * technology and the tooltip while showing only the icon.
 */
export function labelButton(button: HTMLElement, name: string, label: string, iconOnly = false, filled = false) {
  const key = [name, label, iconOnly, filled].join('|');
  if (button.dataset.label === key) return;
  button.dataset.label = key;
  const text = document.createElement('span');
  text.textContent = label;
  if (iconOnly) {
    text.className = 'visually-hidden';
    button.title = label;
  } else button.removeAttribute('title');
  button.replaceChildren(icon(name, filled), text);
}
