import type { NodeRegistry, NodePortRef, Workflow } from '@draflow/core';
import type { ExecutionDetail, ExecutionSummary } from '@draflow/storage';
import { CanvasScene } from './canvas/scene.js';
import { dataPanel } from './details/data.js';
import { button } from './details/fields.js';
import type { Locale, Translate } from './locale.js';
import { groupLayer } from './canvas/groups.js';
import { noteLayer } from './canvas/notes.js';
import { notesOf } from './store/notes.js';
import { icon, labelButton } from './icons.js';

/** `11/29 10:42:03` in the editor's language. */
export function runTime(at: number, lang: string | undefined) {
  return new Date(at).toLocaleString(lang, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function executionReplay(detail: ExecutionDetail, summary: ExecutionSummary, registry: NodeRegistry,
  locale: Locale, t: Translate, copy: ((workflow: Workflow) => void) | undefined) {
  const { workflow, tasks } = detail;
  const root = document.createElement('section');
  root.className = 'replay';
  root.setAttribute('aria-label', t('Execution replay'));
  const title = document.createElement('h3');
  title.textContent = t('Replay') + ' · ' + runTime(summary.startedAt, locale);
  title.tabIndex = -1;
  const about = document.createElement('small');
  about.textContent = [summary.id, t(summary.status), t('Reads the record only; no node runs.')].join(' · ');
  const identity = document.createElement('div');
  identity.className = 'replay-identity';
  identity.append(title, about);
  const head = document.createElement('div');
  head.className = 'replay-head';
  head.append(identity);
  const names = new Map(workflow.nodes.map(n => [n.id, n.name]));
  const scene = new CanvasScene();
  scene.setWorkflow(workflow, registry, new Map());
  const groups = groupLayer(), sticky = noteLayer();
  groups.render(scene.groups ?? [], scene.boxes, scene.collapsed, t);
  const notes = notesOf(workflow) ?? [];
  sticky.render(notes, t);
  for (const note of notes) {
    scene.include(note.x, note.y);
    scene.include(note.x + note.width, note.y + note.height);
  }
  scene.world.prepend(groups.layer, sticky.layer);
  scene.setLocale(locale);
  const graph = document.createElement('div');
  graph.className = 'canvas replay-graph';
  graph.inert = true;
  graph.append(scene.world);
  const resize = new ResizeObserver(() => {
    const b = scene.bounds, w = graph.clientWidth, h = graph.clientHeight;
    if (!b || !w || !h) return;
    const scale = Math.min(1, (w - 16) / (b.right - b.left), (h - 16) / (b.bottom - b.top));
    scene.world.style.transform = `translate(${(w - (b.left + b.right) * scale) / 2}px,${(h - (b.top + b.bottom) * scale) / 2}px) scale(${scale})`;
  });
  resize.observe(graph);
  const topology = document.createElement('details');
  const caption = document.createElement('summary');
  caption.textContent = t('Connections and JSON');
  const ports = (ref: NodePortRef) => (names.get(ref.node) ?? ref.node) + ' · ' + ref.port + '[' + ref.index + ']';
  const wiring = document.createElement('ul');
  for (const edge of workflow.connections) {
    const li = document.createElement('li');
    li.textContent = ports(edge.from) + ' → ' + ports(edge.to);
    wiring.append(li);
  }
  const json = document.createElement('pre');
  topology.ontoggle = () => { json.textContent = topology.open ? JSON.stringify(workflow, null, 2) : ''; };
  topology.append(caption, wiring, json);
  const visited = new Set(tasks.map(entry => entry.nodeId));
  const skipped = workflow.nodes.filter(node => !visited.has(node.id));
  const recordedTitle = document.createElement('strong');
  recordedTitle.textContent = t('Recorded workflow');
  const recorded = document.createElement('div');
  recorded.className = 'replay-recorded';
  recorded.append(recordedTitle, graph, topology);
  root.append(head, recorded);
  const info = detail.orchestration;
  if (info) {
    for (const page of info.pages) {
      const line = document.createElement('p');
      const fields = [
        String(page.node),
        t('Pages completed') + ' ' + page.pages,
        t('Batches completed') + ' ' + page.batches,
        t('Items completed') + ' ' + page.items,
      ];
      if (typeof page.retryAt === 'number')
        fields.push(t('Next retry') + ' ' + new Date(page.retryAt).toLocaleString(locale));
      if (page.error) fields.push(String(page.error));
      line.textContent = fields.join(' · ');
      recorded.append(line);
    }
    const detail = document.createElement('details'),
      label = document.createElement('summary');
    label.textContent =
      t('Related runs and reconciliation') + ' (' + info.calls.length + ' / ' + info.uncertain.length + ')';
    const data = document.createElement('pre');
    detail.ontoggle = () => {
      data.textContent = detail.open
        ? JSON.stringify({ calls: info.calls, uncertain: info.uncertain }, null, 2)
        : '';
    };
    detail.append(label, data);
    recorded.append(detail);
  }
  for (const line of [detail.error?.message, !summary.interrupted && skipped.length && t('Not visited') + ' · ' + skipped.map(n => n.name).join(', ')]) {
    if (line) { const p = document.createElement('p'); p.textContent = line; recorded.append(p); }
  }

  let index = 0;
  const previous = button(t('Previous task'), () => step(-1)), next = button(t('Next task'), () => step(1));
  labelButton(previous, 'chevron-left', t('Previous task'));
  const nextLabel = document.createElement('span');
  nextLabel.textContent = t('Next task');
  next.replaceChildren(nextLabel, icon('chevron'));
  const state = document.createElement('p');
  state.setAttribute('aria-live', 'polite');
  const position = document.createElement('strong');
  const facts = document.createElement('span');
  state.append(position, facts);
  const stepper = document.createElement('div');
  stepper.className = 'replay-stepper';
  stepper.append(previous, next, state);
  const input = dataPanel('Input', t, () => {}), output = dataPanel('Output', t, () => {});
  const panes = document.createElement('div');
  panes.className = 'replay-data';
  panes.append(input.root, output.root);
  const raw = document.createElement('details');
  const rawLabel = document.createElement('summary');
  rawLabel.textContent = t('Recorded task');
  const rawData = document.createElement('pre');
  function showRaw() { rawData.textContent = raw.open ? JSON.stringify(tasks[index], null, 2) : ''; }
  raw.ontoggle = showRaw;
  raw.append(rawLabel, rawData);
  raw.hidden = !tasks.length;
  function step(delta: number) {
    const old = tasks[index];
    if (old) scene.cards.get(old.nodeId)?.element.removeAttribute('aria-pressed');
    index += delta;
    const entry = tasks[index];
    const focused = (root.getRootNode() as ShadowRoot).activeElement;
    previous.disabled = index <= 0;
    next.disabled = index >= tasks.length - 1;
    if (focused === next && next.disabled && !previous.disabled) previous.focus();
    if (focused === previous && previous.disabled && !next.disabled) next.focus();
    input.reset(); output.reset();
    if (!entry) { position.textContent = ''; facts.textContent = t('No recorded tasks'); return; }
    const { task } = entry;
    position.textContent = t('Task') + ` ${index + 1} / ${tasks.length}`;
    facts.textContent = ' · ' + [names.get(entry.nodeId) ?? entry.nodeId, t('Run') + ' ' + entry.runIndex,
      t(task?.status ?? 'Interrupted'), entry.reused && t('reused'), task?.error?.message].filter(Boolean).join(' · ');
    scene.cards.get(entry.nodeId)?.element.setAttribute('aria-pressed', 'true');
    input.set(task?.input ?? entry.input);
    output.set(task?.output);
    showRaw();
  }
  root.append(stepper, panes, raw);
  const copyButton = copy && button(t('Copy to editor'), () => copy(workflow));
  if (copyButton) {
    copyButton.className = 'primary';
    labelButton(copyButton, 'copy', t('Copy to editor'));
    head.append(copyButton);
  }
  step(0);
  return { root, updateCopy(enabled: boolean) { if (copyButton) copyButton.disabled = !enabled; }, focus: () => title.focus(), destroy() { resize.disconnect(); root.remove(); } };
}
