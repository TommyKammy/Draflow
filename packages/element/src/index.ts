import { executionHistory } from './execution-history.js';
import { recordExecution } from './record-execution.js';
import { commandPalette } from './command-palette.js';
import { groupDialog } from './group-dialog.js';
import { notesOf } from './store/notes.js';
import { noteDialog } from './sticky.js';
import {
  createId, ExecutionEngine, NodeRegistry, buildGraph, createWorkflow, downstreamOf, upstreamOf,
  type EngineEvents, type ExecutionEngineOptions, type NodeType,
  type RunData, type TaskData, type RunHandle, type RunOptions, type RunResult, type Workflow,
} from '@draflow/core';
import { translator } from './locale.js';
import { itemCount, portLabels, portSlots, slotName } from './ports.js';
import { labelButton } from './icons.js';
import { connectionDialog } from './connect.js';
import { executionLog } from './execution-log.js';
import { nodeDetails, type PreviewEntry } from './details/view.js';
import { fragment, type Placement } from './store/edit.js';
import { createNodeCreator } from './creator.js';
import { tidyPositions } from './canvas/tidy.js';
import { createCanvas } from './canvas/view.js';
import { Autosave } from './store/autosave.js';
import { History, applyEdit, type Edit } from './store/edit.js';
import type { ExecutionStore, WorkflowStore } from '@draflow/storage';
import { styles } from './styles.js';
import type { ParameterSetLoader } from './details/sets.js';

export type { ParameterSetEntry, ParameterSetLoader, ParameterSetRequest } from './details/sets.js';

export interface EditorOptions {
  workflow?: Workflow;
  nodeTypes?: readonly NodeType[];
  theme?: 'auto' | 'light' | 'dark';
  locale?: 'en' | 'ja';
  readonly?: boolean;
  /** Lists the entries of a node type's parameter sets (`NodeType.parameterSets`), such as published rules. */
  loadParameterSets?: ParameterSetLoader;
  ports?: Pick<ExecutionEngineOptions, 'clock' | 'fetch'> & { storage?: WorkflowStore; executions?: ExecutionStore };
  onChange?: (workflow: Workflow, meta: ChangeMeta) => void;
  onRun?: (event: EditorRunEvent) => void;
}

export interface ChangeMeta {
  source: Edit['type'] | 'undo' | 'redo' | 'replay-copy';
  dirty: boolean;
}

export type EditorRunEvent = {
  [K in keyof EngineEvents]: { type: K; detail: EngineEvents[K] }
}[keyof EngineEvents];

const messages = {
  en: { run: 'Run workflow', running: 'Running…', output: 'Output', empty: 'Run the workflow to see its output.', count: (n: number) => n + (n === 1 ? ' item' : ' items') },
  ja: { run: '実行', running: '実行中…', output: '出力', empty: '実行すると結果が表示されます。', count: (n: number) => n + '件' },
};

// A remount on the same host and storage can outlive an in-flight or failed write.
const detachedSaves = new WeakMap<HTMLElement, WeakMap<WorkflowStore, Autosave>>();

function reusableTasks(workflow: Workflow, result: RunResult): RunData | undefined {
  if (result.status !== 'success' && !result.failedNodeId) return;
  // A handled error can also produce output. Its consumers must see the new result on retry.
  const entries = Object.entries(result.runData);
  const invalid = new Set(entries.filter(([, tasks]) =>
    !tasks.length || tasks.some(task => task.status !== 'success' || !task.output)).map(([id]) => id));
  if (invalid.size) {
    const graph = buildGraph(workflow);
    for (const id of [...invalid]) {
      for (const downstream of downstreamOf(graph, id)) invalid.add(downstream);
    }
  }
  return Object.fromEntries(entries.filter(([id]) => !invalid.has(id)));
}

export function createWorkflowEditor(host: HTMLElement, options: EditorOptions = {}) {
  const root = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  if (root.childNodes.length) throw new Error('Editor host is already in use');
  let workflow = structuredClone(options.workflow ?? createWorkflow());
  const registry = new NodeRegistry().registerAll([...(options.nodeTypes ?? [])]);
  const engine = new ExecutionEngine({ ...options.ports, registry, preview: true });
  let active: RunHandle | undefined;
  let disposed = false;
  let subscriptions: (() => void)[] = [];
  let labels = messages[options.locale ?? 'en'];
  let readonly = options.readonly ?? false;
  let loadParameterSets = options.loadParameterSets;
  // `ports` breaks a multi-output node's result down by branch, e.g. If → True 0 · False 1.
  let summary: { node?: string; count: number; ports?: { key: string; index: number; label?: string; repeated?: boolean; count: number }[] } | undefined;
  let failure: string | undefined;
  let failedNode: Workflow['nodes'][number] | undefined;
  let staleOutput = false;

  const style = document.createElement('style');
  style.textContent = styles;
  const shell = document.createElement('section');
  shell.className = 'editor';
  shell.dataset.theme = options.theme ?? 'auto';
  shell.lang = options.locale ?? 'en';
  const header = document.createElement('header');
  const title = document.createElement('h2');
  const button = document.createElement('button');
  button.type = 'button';
  const outputTitle = document.createElement('h3');
  outputTitle.textContent = labels.output;
  const status = document.createElement('p');
  status.setAttribute('role', 'status');
  const badge = document.createElement('span');
  badge.className = 'result-badge';
  const resultHeading = document.createElement('div');
  resultHeading.className = 'result-heading';
  resultHeading.append(outputTitle, badge);
  const output = document.createElement('pre');
  const stopButton = tool(stop);
  header.append(title, button, stopButton);
  const log = executionLog(clearExecution, translator(options.locale ?? 'en'));
  let history = new History();
  const storage = options.ports?.storage;
  const notifySave = () => { if (!disposed) refreshEditing(); };
  const saveError = (workflowId: string, message: string) => {
    if (!disposed) host.dispatchEvent(new CustomEvent('draflow-toast', {
      detail: { workflowId, message }, bubbles: true, composed: true,
    }));
  };
  const resumed = storage && detachedSaves.get(host)?.get(storage);
  const saves = resumed ?? new Autosave(storage, notifySave, saveError);
  if (resumed && storage) {
    detachedSaves.get(host)?.delete(storage);
    saves.reconnect(workflow, notifySave, saveError);
  } else saves.open(workflow);
  const canEdit = () => !disposed && !readonly && !active;
  const catalog = registry.types().map(id => registry.require(id));
  const creator = createNodeCreator(catalog, (nodeType, placement) => {
    let preferred;
    if (placement) {
      const start = canvas.scene.cards.get(placement.from.node)?.node.position;
      const end = placement.edge && canvas.scene.cards.get(placement.edge.to.node)?.node.position;
      if (start) preferred = end ? { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 }
        : { x: start.x + 256, y: start.y };
    }
    commit({ type: 'add', nodeType, position: canvas.centerPoint(preferred), ...(placement && { placement }) });
  });
  let selectedEdge: string | undefined;
  function creatorSource(from: Placement['from']) {
    const node = workflow.nodes.find(n => n.id === from.node);
    if (!node) return undefined;
    const outputs = registry.get(node.type, node.typeVersion)?.ports.outputs ?? [];
    const label = portLabels(outputs)[from.port]?.[from.index];
    return { node: node.name, port: slotName(translator(locale()), from.port, from.index, label) };
  }
  const locale = () => shell.lang === 'ja' ? 'ja' : 'en';
  let cached: RunData | undefined;
  const dirty = new Set<string>();
  const displayed = new Map<string, TaskData>();
  const previewInputs = new Map<string, PreviewEntry[]>();
  let failedDestination: string | undefined;
  const makeDetails = () => nodeDetails({ registry, engine, canEdit,
    get: id => workflow.nodes.find(n => n.id === id),
    rename: (id, name) => commit({ type: 'rename', id, name }),
    nameTaken: (id, name) => workflow.nodes.some(node => node.id !== id && node.name === name),
    tasks: id => previewInputs.get(id) ?? [],
    hasOutput: id => displayed.has(id),
    ancestors: id => {
      const ids = upstreamOf(buildGraph(workflow), id);
      return workflow.nodes.filter(n => n.id !== id && ids.has(n.id)).map(n => n.name);
    },
    pinned: id => workflow.pinData && Object.hasOwn(workflow.pinData, id) ? workflow.pinData[id] : undefined,
    pin: (id, items) => commit({ type: 'pin', id, items }),
    commit: (node, control) => {
      const before = workflow.nodes.find(n => n.id === node.id);
      const declared = registry.get(node.type, node.typeVersion)?.ports.outputs;
      const removeErrorOutput = before?.settings?.onError === 'errorOutput' && node.settings?.onError !== 'errorOutput' &&
        !!declared && !declared.some(p => p.type === 'error');
      const removePin = node.settings?.onError === 'errorOutput' && before?.settings?.onError !== 'errorOutput';
      commit({ type: 'configure', node, removeErrorOutput, removePin }, control);
    },
    execute: runNode, previous: runPreviousNodes, stop, running: () => !!active,
    failure: id => !failedNode || id === failedNode.id ? failure :
      id === failedDestination ? failedNode.name + ' · ' + failure : undefined,
    duplicate: id => commit({ type: 'paste', fragment: fragment(workflow, new Set([id])) }),
    parameterSets: () => loadParameterSets,
  }, translator(locale()));
  let details = makeDetails();
  const sticky = noteDialog((id, value) => {
    commit({ type: 'note', id, ...(value && { value }) });
    if (value) canvas.focusNote(id);
    else addNote.focus();
  });
  const groupForm = groupDialog((id, value) => {
    commit({ type: 'group', id, ...(value && { value }) });
    if (value) canvas.focusGroup(id);
    else canvas.panel.querySelector<HTMLElement>('.canvas')?.focus();
  });
  const canvas = createCanvas(host, registry, { enabled: canEdit, document: () => workflow, commit, undo, redo,
    editGroup: g => groupForm.open(g, true, translator(locale())), selectionChanged: refreshEditing,
    openNote: note => sticky.open(note, true, canEdit(), translator(locale())),
    openDetails: id => details.open(id),
    createFrom: from => { if (canEdit()) creator.open(locale(), { from }, creatorSource(from)); },
    selectEdge: id => { selectedEdge = id; refreshEditing(); },
  });
  const tools = document.createElement('div');
  tools.className = 'edit-tools';
  function tool(action: () => void) {
    const control = document.createElement('button');
    control.type = 'button';
    control.onclick = action;
    return control;
  }
  const add = tool(() => {
    const edge = workflow.connections.find(e => e.id === selectedEdge);
    creator.open(locale(), edge ? { from: edge.from, edge } : undefined, edge && creatorSource(edge.from));
  });
  const wiring = connectionDialog(canvas.scene, (from, to) => commit({ type: 'connect', from, to }));
  const connect = tool(() => wiring.open(translator(locale())));
  const addNote = tool(() => {
    if (!canEdit() || !canvas.notesEditable()) return;
    sticky.open({ id: createId('note'), text: '', color: 'yellow', ...canvas.centerPoint(undefined, 208, 128), width: 208, height: 128 },
      false, true, translator(locale()));
  });
  const group = tool(() => {
    const members = [...canvas.selection()];
    groupForm.open({ id: createId('group'), label: translator(locale())('Group'), members, collapsed: false }, false, translator(locale()));
  });
  const tidy = tool(() => {
    if (!canEdit()) return;
    const positions = tidyPositions(workflow, canvas.selection());
    if (positions.size) commit({ type: 'move', positions });
  });
  const remove = tool(canvas.remove);
  const backward = tool(undo), forward = tool(redo);
  const saveState = document.createElement('span');
  saveState.setAttribute('aria-live', 'polite');
  const retry = tool(() => saves.flush());
  tools.setAttribute('role', 'toolbar');
  tools.append(connect, addNote, group, tidy, remove);
  add.className = 'add-node';
  for (const control of [backward, forward]) control.className = 'icon-button';
  for (const control of [connect, addNote, group, tidy, remove]) control.className = 'icon-button';
  saveState.className = 'save-state';
  retry.className = 'quiet';
  // Actions for the single selected node, drawn above it inside the panned and zoomed world.
  const nodeBar = document.createElement('div');
  nodeBar.className = 'node-actions';
  nodeBar.setAttribute('role', 'toolbar');
  nodeBar.hidden = true;
  const barTarget = () => { const ids = canvas.selection(); return ids.size === 1 ? [...ids][0] : undefined; };
  const barRun = (partial: (id: string) => unknown) => () => {
    const id = barTarget();
    if (!id) return;
    try { partial(id); } catch (error) { failure = error instanceof Error ? error.message : String(error); refresh(); }
  };
  const barStep = tool(barRun(runNode)), barPrevious = tool(barRun(runPreviousNodes));
  const barOpen = tool(() => { const id = barTarget(); if (id) details.open(id); });
  const barDelete = tool(canvas.remove);
  for (const control of [barPrevious, barOpen, barDelete]) control.className = 'icon-button';
  nodeBar.append(barStep, barPrevious, barOpen, barDelete);
  // The canvas would otherwise start a marquee, open details or delete on these events.
  for (const type of ['pointerdown', 'click', 'dblclick', 'keydown'] as const) nodeBar.addEventListener(type, e => e.stopPropagation());
  canvas.scene.world.append(nodeBar);
  const palette = commandPalette([
    { id: 'add', label: () => selectedEdge ? 'Insert node' : 'Add node', control: add },
    { id: 'fit', label: 'Fit view', control: canvas.fitButton },
    { id: 'tidy', label: 'Tidy Up', control: tidy },
    { id: 'group', label: 'Group nodes', control: group },
    { id: 'note', label: 'Add sticky note', control: addNote },
    { id: 'run', label: 'Run workflow', control: button },
    { id: 'stop', label: 'Stop', control: stopButton },
  ], locale);
  const commands = tool(() => { commands.focus(); palette.open(); });
  commands.setAttribute('aria-keyshortcuts', 'Control+K Meta+K');
  shell.addEventListener('keydown', e => {
    if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || e.altKey || e.shiftKey ||
        !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'k' || shell.querySelector('dialog[open]')) return;
    if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.closest('input,textarea,select'))) return;
    e.preventDefault();
    e.stopPropagation();
    palette.open();
  }, { capture: true });
  const heading = document.createElement('div');
  heading.className = 'editor-title';
  heading.append(title, saveState, retry);
  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  button.className = 'primary';
  stopButton.className = 'stop';
  header.replaceChildren(heading, spacer, backward, forward, commands, button, stopButton);
  // The canvas fills the space between the header and the results; tools float over it.
  const stage = document.createElement('div');
  stage.className = 'canvas-stage';
  const manual = catalog.find(type => type.type === 'draflow.manualTrigger' && !type.meta.hidden);
  const start = tool(() => {
    if (manual && !workflow.nodes.length) commit({ type: 'add', nodeType: manual, position: canvas.centerPoint() });
  });
  start.className = 'empty-start primary';
  stage.append(canvas.panel, tools, add, start);
  const results = document.createElement('section');
  results.className = 'results';
  const outputArea = document.createElement('div');
  outputArea.className = 'results-output';
  const inspectFailure = tool(() => {
    if (failedNode) details.open(failedNode.id);
  });
  outputArea.append(resultHeading, status, output, inspectFailure);
  results.append(outputArea, log.panel);
  shell.append(palette.dialog, header, stage, results, groupForm.dialog, sticky.dialog, wiring.dialog, creator.dialog, details.dialog);
  // Public `::part()` names. Keep these stable: hosts style the editor through them.
  const parts: [Element, string][] = [[shell, 'editor'], [header, 'header'], [title, 'title'], [button, 'run-button'],
    [stage, 'canvas'], [tools, 'toolbar'], [add, 'add-node'], [nodeBar, 'node-actions'], [results, 'results'],
    [canvas.panel.querySelector('.view-controls')!, 'view-controls'],
    [palette.dialog, 'dialog command-palette'], [groupForm.dialog, 'dialog group-dialog'], [sticky.dialog, 'dialog note-dialog'],
    [wiring.dialog, 'dialog connect-dialog'], [creator.dialog, 'dialog node-creator']];
  for (const [element, name] of parts) element.setAttribute('part', name);
  const executions = options.ports?.executions;
  const archive = executions && executionHistory(executions, () => workflow, () => !readonly, translator(locale()), registry, canEdit, copyReplay);
  if (archive) {
    header.insertBefore(archive.button, button);
    header.after(archive.warning);
    shell.append(archive.dialog);
    archive.dialog.setAttribute('part', 'dialog execution-history');
  }
  root.append(style, shell);

  function updateButton() {
    button.disabled = !!active || readonly || workflow.nodes.length === 0;
    stopButton.hidden = !active;
    labelButton(stopButton, 'stop', shell.lang === 'ja' ? '停止' : 'Stop', false, true);
    labelButton(button, 'run', active ? labels.running : labels.run, false, true);
  }

  function refreshEditing() {
    const ja = shell.lang === 'ja';
    const t = translator(locale());
    labelButton(commands, 'search', t('Command palette'));
    start.hidden = !manual || !canEdit() || workflow.nodes.length > 0 || notesOf(workflow)?.length !== 0;
    start.textContent = ja ? '＋ 手動実行から始める' : '+ Start with a manual trigger';
    tools.hidden = readonly;
    add.hidden = backward.hidden = forward.hidden = readonly;
    labelButton(add, 'plus', selectedEdge ? (ja ? '接続にノードを挿入' : 'Insert node') : (ja ? 'ノードを追加' : 'Add node'));
    labelButton(remove, 'trash', ja ? '削除' : 'Delete', true);
    labelButton(backward, 'undo', ja ? '元に戻す' : 'Undo', true);
    labelButton(forward, 'redo', ja ? 'やり直す' : 'Redo', true);
    retry.textContent = ja ? '保存を再試行' : 'Retry save';
    labelButton(connect, 'link', t('Connect nodes'), true);
    connect.disabled = !canEdit() || !workflow.nodes.length;
    labelButton(addNote, 'note', t('Add sticky note'), true);
    addNote.disabled = !canEdit() || !canvas.notesEditable();
    labelButton(group, 'group', t('Group nodes'), true);
    group.disabled = !canEdit() || !canvas.scene.groups || !canvas.selection().size ||
      [...canvas.selection()].some(id => canvas.scene.owner.has(id));
    canvas.refreshGroups();
    labelButton(tidy, 'tidy', ja ? '自動整列' : 'Tidy Up', true);
    tidy.disabled = !canEdit() || !workflow.nodes.length;
    remove.disabled = !canEdit();
    add.disabled = !canEdit() || !catalog.some(t => !t.meta.hidden);
    backward.disabled = !canEdit() || !history.canUndo;
    forward.disabled = !canEdit() || !history.canRedo;
    palette.refresh();
    retry.hidden = !saves.error;
    saveState.textContent = saves.error || (options.ports?.storage
      ? (saves.activePending ? (ja ? '未保存' : 'Unsaved') : (ja ? '保存済み' : 'Saved')) : '');
    saveState.dataset.state = saves.error ? 'error' : saves.activePending ? 'pending' : 'saved';
    const target = barTarget();
    const node = target === undefined ? undefined : workflow.nodes.find(n => n.id === target);
    nodeBar.hidden = !node || readonly || !!active || !!canvas.scene.cards.get(node.id)?.element.hidden;
    if (node) {
      nodeBar.style.left = node.position.x + 'px';
      nodeBar.style.top = node.position.y - 48 + 'px';
      barPrevious.disabled = !workflow.connections.some(edge => edge.to.node === node.id);
    }
    labelButton(barStep, 'run', ja ? 'このノードまで実行' : 'Run node', false, true);
    labelButton(barPrevious, 'previous', ja ? '前のノードまで実行' : 'Run previous nodes', true);
    labelButton(barOpen, 'open', ja ? '詳細を開く' : 'Open details', true);
    labelButton(barDelete, 'trash', ja ? 'ノードを削除' : 'Delete node', true);
  }
  function change(next: Workflow, source: ChangeMeta['source']) {
    if (next === workflow) return;
    if (source !== 'configure') lastControl = undefined;
    const previous = workflow;
    groupForm.dialog.close();
    sticky.dialog.close();
    wiring.dialog.close();
    creator.dialog.close();
    workflow = next;
    const added = ['add', 'paste'].includes(source)
      ? new Set(next.nodes.slice(previous.nodes.length).map(n => n.id)) : undefined;
    canvas.applyWorkflow(next, added);
    if (source === 'add') canvas.focusNode(next.nodes[next.nodes.length - 1]!.id);
    // Undo of a move shares all computation-relevant fields with the previous revision.
    let structural = previous.connections !== next.connections ||
      previous.nodes.length !== next.nodes.length;
    const changed = new Set<string>();
    previous.nodes.forEach((before, i) => {
      const after = next.nodes[i];
      if (!after || before.id !== after.id || before.name !== after.name) structural = true;
      else if (before.parameters !== after.parameters || before.settings !== after.settings ||
        before.disabled !== after.disabled || previous.pinData?.[after.id] !== next.pinData?.[after.id]) changed.add(after.id);
    });
    if (structural || changed.size) {
      if (structural) {
        cached = undefined;
        dirty.clear();
        previewInputs.clear();
      } else {
        // A configuration edit changes this node's output, but not its incoming items.
        const newlyDirty = [...changed].filter(id => !dirty.has(id));
        if (newlyDirty.length && previewInputs.size) {
          const graph = buildGraph(next);
          for (const id of newlyDirty) {
            for (const downstream of downstreamOf(graph, id)) previewInputs.delete(downstream);
          }
        }
        for (const id of newlyDirty) dirty.add(id);
      }
      staleOutput = staleOutput || !!summary;
      log.reset(staleOutput || !!cached || previewInputs.size > 0);
      displayed.clear();
      canvas.scene.resetRun();
      summary = undefined;
      failedNode = undefined;
      failure = undefined;
      details.refreshData();
    }
    if (source === 'undo' || source === 'redo') details.close();
    saves.changed(next);
    refresh();
    notifyChange(source);
  }
  function notifyChange(source: ChangeMeta['source']) {
    const meta = { source, dirty: saves.dirty };
    const snapshot = structuredClone(workflow);
    host.dispatchEvent(new CustomEvent('draflow-change', { detail: { workflow: snapshot, ...meta }, bubbles: true, composed: true }));
    options.onChange?.(snapshot, meta);
  }
  let lastControl: HTMLElement | undefined;
  let lastEditAt = 0;
  function commit(edit: Edit, control?: HTMLElement) {
    if (!canEdit()) return;
    const next = applyEdit(workflow, edit);
    if (next === workflow) return;
    const now = performance.now();
    if (!control || control !== lastControl || now - lastEditAt > 300) history.record(workflow);
    lastControl = control;
    lastEditAt = now;
    change(next, edit.type);
  }
  function undo() { if (canEdit()) change(history.undo(workflow), 'undo'); }
  function redo() { if (canEdit()) change(history.redo(workflow), 'redo'); }
  const win = host.ownerDocument.defaultView!;
  const lifetime = new AbortController();
  win.addEventListener('beforeunload', event => {
    if (saves.pending) { event.preventDefault(); event.returnValue = true; }
  }, { signal: lifetime.signal });
  win.addEventListener('pagehide', () => saves.flush(), { signal: lifetime.signal });

  function refresh() {
    outputTitle.textContent = labels.output;
    badge.hidden = !summary;
    badge.textContent = translator(locale())('success');
    inspectFailure.hidden = !failure || !failedNode;
    if (failedNode) inspectFailure.textContent = locale() === 'ja' ? failedNode.name + ' を開く' : 'Open ' + failedNode.name;
    status.textContent = active ? labels.running : failure ?? (summary
      ? [summary.node, ...(summary.ports?.map(p => portName(p) + ' ' + labels.count(p.count)) ?? [labels.count(summary.count)])]
        .filter(Boolean).join(' · ')
      : staleOutput ? (locale() === 'ja' ? '編集前の出力です。再実行すると更新します。' : 'Output before edits. Run again to update.')
      : manual && !readonly && !workflow.nodes.length ? (locale() === 'ja' ? '開始ノードを追加すると実行できます。' : 'Add a trigger to run the workflow.')
      : labels.empty);
    updateButton();
    archive?.updateCopy();
    refreshEditing();
  }

  function resetView() {
    archive?.reset();
    details.close();
    log.reset();
    cached = undefined;
    dirty.clear();
    displayed.clear();
    previewInputs.clear();
    lastControl = undefined;
    title.textContent = workflow.name;
    palette.dialog.close();
    groupForm.dialog.close();
    sticky.dialog.close();
    wiring.dialog.close();
    creator.dialog.close();
    canvas.setWorkflow(workflow);
    canvas.scene.resetRun();
    failedNode = undefined;
    failure = undefined;
    summary = undefined;
    staleOutput = false;
    output.textContent = '';
    refresh();
  }

  function detach() {
    for (const off of subscriptions) off();
    subscriptions = [];
    active = undefined;
    if (!readonly) canvas.resetGroupView();
  }

  function abandon() {
    active?.cancel();
    detach();
  }

  function publish(event: EditorRunEvent) {
    // Public listeners may annotate the payload while the engine is still routing the task.
    const external = structuredClone(event);
    host.dispatchEvent(new CustomEvent('draflow-' + event.type.replace(':', '-'), {
      detail: external.detail, bubbles: true, composed: true,
    }));
    options.onRun?.(external);
  }

  function showResult(result: RunResult) {
    if (result.status === 'error') {
      failedNode = workflow.nodes.find(node => node.id === result.failedNodeId);
    }
    if (result.status !== 'success') {
      failure = result.error?.message ?? result.status;
      return;
    }
    const tasks = [...displayed.values()];
    const last = tasks.reduce<typeof tasks[number] | undefined>(
      (latest, task) => !latest || task.executionIndex > latest.executionIndex ? task : latest, undefined,
    );
    const items = last?.output?.main?.flatMap(port => port ?? []) ?? [];
    const node = workflow.nodes.find(entry => entry.id === last?.nodeId);
    const declared = node && registry.get(node.type, node.typeVersion)?.ports.outputs;
    const slots = declared && declared.length > 1 ? portSlots(declared) : undefined;
    // Labels need not be unique, so a repeated label keeps its slot (`Result · main[1]`) to stay distinct.
    const repeated = (label?: string) => !!label && (slots?.filter(s => s.port.label === label).length ?? 0) > 1;
    const ports = slots?.map(({ port, key, index }) => ({
      key, index, count: itemCount(last?.output, key, index),
      ...(port.label ? { label: port.label } : {}), ...(repeated(port.label) ? { repeated: true } : {}),
    }));
    summary = { count: items.length, ...(node ? { node: node.name } : {}), ...(ports ? { ports } : {}) };
    output.textContent = JSON.stringify(ports
      ? Object.fromEntries(ports.map(p => [portName(p), (last?.output?.[p.key]?.[p.index] ?? []).map(item => item.json)]))
      : items.map(item => item.json), null, 2);
  }

  function portName(port: { key: string; index: number; label?: string; repeated?: boolean }) {
    const t = translator(locale());
    return port.label && !port.repeated ? t(port.label) : slotName(t, port.key, port.index, port.label);
  }

  function clearExecution() {
    if (disposed || active) return;
    cached = undefined;
    dirty.clear();
    displayed.clear();
    previewInputs.clear();
    log.reset();
    canvas.scene.resetRun();
    staleOutput = false;
    output.textContent = '';
    summary = undefined;
    failedNode = undefined;
    failure = undefined;
    details.refreshData();
    refresh();
  }

  function stop() { active?.cancel(); }

  function runPartial(id: string, destinationMode: 'exclusive' | 'inclusive') {
    if (!details.flush(true, destinationMode !== 'exclusive')) throw new Error('Invalid node parameters');
    return run({ destinationNodeId: id, destinationMode, ...(cached && { runData: cached }), dirtyNodeIds: [...dirty, id] });
  }
  function runNode(id: string) { return runPartial(id, 'inclusive'); }
  function runPreviousNodes(id: string) { return runPartial(id, 'exclusive'); }

  function run(runOptions: RunOptions = {}): RunHandle {
    if (disposed || readonly || active) throw new Error('Editor cannot start a run');
    if (!details.flush(true, runOptions.destinationMode !== 'exclusive')) throw new Error('Invalid node parameters');
    const snapshot = structuredClone(workflow);
    let handle: RunHandle;
    try {
      handle = engine.run(snapshot, runOptions);
    } catch (error) {
      // Validation failed before anything ran. Keep previously completed upstream work.
      failedNode = undefined;
      failure = String(error);
      log.fail(failure, snapshot.name);
      details.refreshData();
      refresh();
      throw error;
    }
    if (executions && archive && snapshot.settings.saveExecutionData !== 'none') {
      const visible = () => !disposed && snapshot.id === workflow.id;
      recordExecution(executions, handle, snapshot, runOptions,
        () => { if (visible()) void archive.refresh(); },
        error => { if (visible()) archive.failed(error); });
    }
    log.start(handle.id, snapshot.name);
    groupForm.dialog.close();
    sticky.dialog.close();
    wiring.dialog.close();
    creator.dialog.close();
    canvas.cancelEdit();
    active = handle;
    displayed.clear();
    previewInputs.clear();
    canvas.scene.resetRun();
    staleOutput = false;
    output.textContent = '';
    failedNode = undefined;
    failure = undefined;
    summary = undefined;
    details.refresh();
    refresh();
    subscriptions = [
      handle.on('run:start', detail => publish({ type: 'run:start', detail })),
      handle.on('node:start', detail => {
        if (active !== handle) return;
        log.nodeStart(detail);
        canvas.scene.mark(detail.nodeId, 'running');
        publish({ type: 'node:start', detail });
      }),
      handle.on('node:finish', detail => {
        if (active !== handle) return;
        log.nodeFinish(detail);
        displayed.set(detail.nodeId, detail.task);
        const tasks = previewInputs.get(detail.nodeId) ?? [];
        tasks[detail.runIndex] = detail.task;
        previewInputs.set(detail.nodeId, tasks);
        const count = Object.values(detail.task.output ?? {}).reduce(
          (total, ports) => total + ports.reduce((sum, items) => sum + (items?.length ?? 0), 0), 0,
        );
        if (detail.task.status !== 'waiting') canvas.scene.mark(detail.nodeId, detail.task.status, count, detail.task.output);
        publish({ type: 'node:finish', detail });
      }),
      handle.on('run:finish', detail => {
        if (active !== handle) return;
        if (detail.result.status === 'error' || detail.result.status === 'canceled') {
          for (const [id, card] of canvas.scene.cards) {
            if (card.state === 'running') canvas.scene.mark(id, detail.result.status);
          }
        }
        detach();
        const result = detail.result;
        log.finish(result, snapshot.name);
        // The engine already removed dirty tasks and their descendants. Preserve clean branches
        // across partial runs, including successful sends before a downstream failure.
        cached = reusableTasks(snapshot, result);
        const inputs = engine.destinationInputs(result);
        if (runOptions.destinationNodeId && inputs.length) previewInputs.set(runOptions.destinationNodeId, inputs);
        failedDestination = runOptions.destinationNodeId;
        dirty.clear();
        showResult(result);
        details.refresh();
        refresh();
        publish({ type: 'run:finish', detail });
      }),
    ];
    const done = handle.done.then(result => structuredClone(result));
    void done.catch((error: unknown) => {
      if (active !== handle) return;
      detach();
      failure = String(error);
      log.fail(failure, snapshot.name, handle.id);
      cached = undefined;
      details.refresh();
      refresh();
    });
    return {
      id: handle.id, cancel: handle.cancel, done,
      on: (event, listener) => handle.on(event, payload => listener(structuredClone(payload))),
    };
  }

  function openDocument(next: Workflow, fresh = false) {
    if (disposed) throw new Error('Editor has been destroyed');
    const snapshot = structuredClone(next);
    details.flush();
    abandon();
    workflow = snapshot;
    history = new History();
    saves.open(snapshot, fresh);
    resetView();
  }

  function copyReplay(recorded: Workflow) {
    if (!canEdit()) return;
    openDocument({ ...recorded, id: createId('workflow') }, true);
    archive?.button.focus();
    notifyChange('replay-copy');
  }

  button.onclick = () => {
    try { run(); } catch (error) {
      summary = undefined;
      failedNode = undefined;
      staleOutput = false;
      output.textContent = '';
      failure = String(error);
      refresh();
    }
  };
  canvas.setLocale(options.locale ?? 'en');
  resetView();
  return {
    undo, redo,
    fitView: canvas.fitView,
    focusNode: canvas.focusNode,
    run, runNode, runPreviousNodes, clearExecution, stop,
    setPresentation(settings: Pick<EditorOptions, 'locale' | 'theme' | 'readonly'>) {
      const nextLocale = settings.locale;
      const localeChanged = nextLocale !== undefined && nextLocale !== shell.lang;
      if (localeChanged || (settings.readonly !== undefined && settings.readonly !== readonly)) {
        archive?.reset();
        palette.dialog.close();
        details.flush();
        details.close();
        groupForm.dialog.close();
        sticky.dialog.close();
        wiring.dialog.close();
        creator.dialog.close();
      }
      if (settings.theme !== undefined) shell.dataset.theme = settings.theme;
      if (localeChanged) {
        labels = messages[nextLocale];
        shell.lang = nextLocale;
        canvas.setLocale(nextLocale);
        const oldDialog = details.dialog;
        details = makeDetails();
        oldDialog.replaceWith(details.dialog);
        log.setLocale(translator(nextLocale));
        archive?.setLocale(translator(nextLocale));
      }
      if (settings.readonly !== undefined && settings.readonly !== readonly) {
        readonly = settings.readonly;
        canvas.resetGroupView();
        if (readonly) { canvas.cancelEdit(); active?.cancel(); }
      }
      refresh();
    },
    setParameterSetLoader(loader: ParameterSetLoader | undefined) {
      loadParameterSets = loader;
      details.parameterSetsChanged();
    },
    getWorkflow: () => structuredClone(workflow),
    setWorkflow: (next: Workflow) => openDocument(next),
    destroy() {
      if (disposed) return;
      details.flush();
      details.close();
      disposed = true;
      archive?.reset();
      lifetime.abort();
      saves.disconnect();
      if (storage && saves.pending) {
        const sessions = detachedSaves.get(host) ?? new WeakMap<WorkflowStore, Autosave>();
        sessions.set(storage, saves);
        detachedSaves.set(host, sessions);
      }
      abandon();
      button.onclick = null;
      canvas.destroy();
      shell.remove();
      style.remove();
    },
  };
}

export type WorkflowEditor = ReturnType<typeof createWorkflowEditor>;
