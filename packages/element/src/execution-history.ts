import { executionReplay, runTime } from './execution-replay.js';
import type { NodeRegistry, RunStatus, Workflow } from '@draflow/core';
import type { ExecutionStore, ExecutionSummary } from '@draflow/storage';
import type { Translate } from './locale.js';
import { labelButton } from './icons.js';

function duration(row: ExecutionSummary) {
  const ms = Math.max(0, row.stoppedAt - row.startedAt);
  return ms < 1000 ? ms + ' ms' : (ms / 1000).toFixed(1) + ' s';
}

export function executionHistory(store: ExecutionStore, current: () => Workflow, canDelete: () => boolean, t: Translate,
  registry: NodeRegistry, canCopy: () => boolean, copy: (workflow: Workflow) => void) {
  const button = document.createElement('button'), close = document.createElement('button');
  button.type = close.type = 'button';
  close.className = 'icon-button';
  const dialog = document.createElement('dialog');
  dialog.className = 'execution-history';
  dialog.setAttribute('aria-labelledby', 'history-title');
  const title = document.createElement('h2');
  title.id = 'history-title';
  const subtitle = document.createElement('small');
  const heading = document.createElement('div');
  heading.className = 'history-identity';
  heading.append(title, subtitle);
  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  const header = document.createElement('header');
  header.append(heading, spacer, close);

  const filter = document.createElement('select');
  filter.autofocus = true;
  const filterLabel = document.createElement('label');
  const filterText = document.createElement('span');
  filterLabel.append(filterText, filter);
  const tools = document.createElement('div');
  tools.className = 'history-tools';
  tools.append(filterLabel);
  const list = document.createElement('ul');
  const message = document.createElement('p');
  message.className = 'history-message';
  message.setAttribute('aria-live', 'polite');
  const runs = document.createElement('div');
  runs.className = 'history-runs';
  runs.append(tools, message, list);

  const stage = document.createElement('div');
  stage.className = 'history-replay';
  const placeholder = document.createElement('p');
  placeholder.className = 'replay-empty';
  stage.append(placeholder);
  const body = document.createElement('div');
  body.className = 'history-body';
  body.append(runs, stage);

  const warning = document.createElement('p');
  warning.setAttribute('aria-live', 'polite');
  let request = 0, selection = 0;
  let inspecting: string | undefined;
  let deletedDuringList = new Set<string>();
  let replay: ReturnType<typeof executionReplay> | undefined;
  const lang = () => dialog.closest('[lang]')?.getAttribute('lang') || undefined;
  function clearReplay() {
    selection++; inspecting = undefined;
    replay?.destroy();
    replay = undefined;
    placeholder.hidden = false;
    for (const card of list.querySelectorAll('[aria-current]')) card.removeAttribute('aria-current');
  }
  function setLocale(next: Translate) {
    t = next;
    title.textContent = t('Execution history');
    labelButton(button, 'history', t('Execution history'));
    labelButton(close, 'close', t('Close'), true);
    filterText.textContent = t('Status');
    filter.setAttribute('aria-label', t('Execution status'));
    placeholder.textContent = t('Choose a run to replay it.');
    const value = filter.value;
    filter.replaceChildren(...['', 'success', 'error', 'waiting', 'canceled'].map(status => new Option(t(status || 'All statuses'), status)));
    filter.value = value;
  }
  function card(row: ExecutionSummary & { hasDetail: boolean }) {
    const scope = [row.startNodeId && t('From node'), row.startNodeId, row.destinationNodeId && t(row.destinationMode === 'exclusive' ? 'Before node' : 'Through node'),
      row.destinationNodeId].filter(Boolean).join(' ');
    const status = document.createElement('span');
    status.className = 'run-status';
    status.dataset.status = row.status;
    status.textContent = t(row.status);
    const time = document.createElement('time');
    time.dateTime = new Date(row.startedAt).toISOString();
    time.textContent = runTime(row.startedAt, lang());
    const took = document.createElement('span');
    took.className = 'run-duration';
    took.textContent = duration(row);
    const top = document.createElement('span');
    top.className = 'run-top';
    top.append(status, time, took);
    const kind = document.createElement('span');
    kind.textContent = scope || t('Full workflow');
    const tasks = document.createElement('span');
    tasks.className = 'run-tasks';
    tasks.textContent = [...(row.interrupted ? [t('Interrupted')]
      : [t('Executed tasks') + ' ' + row.executed, t('reused') + ' ' + row.reused]), !row.hasDetail && t('Detail omitted')].filter(Boolean).join(' · ');
    const id = document.createElement('span');
    id.className = 'run-id';
    id.textContent = row.id;
    // A run without a recorded detail cannot be replayed, so it is not a button.
    const element = document.createElement(row.hasDetail ? 'button' : 'div');
    element.className = 'run-card';
    if (row.hasDetail) {
      (element as HTMLButtonElement).type = 'button';
      const action = document.createElement('span');
      action.className = 'visually-hidden';
      action.textContent = t('Replay');
      element.append(action);
    }
    element.append(top, kind, tasks, id);
    return element;
  }
  async function refresh() {
    if (!dialog.open) return;
    clearReplay();
    const generation = ++request, workflow = current(), workflowId = workflow.id;
    const valid = () => dialog.open && generation === request && current().id === workflowId;
    subtitle.textContent = workflow.name;
    deletedDuringList = new Set();
    list.replaceChildren();
    message.textContent = t('Loading history');
    try {
      const result = await store.list(workflowId, (filter.value || undefined) as RunStatus | undefined);
      if (!valid()) return;
      const rows = result.filter(row => !deletedDuringList.has(row.id));
      message.textContent = rows.length ? '' : t('No executions');
      for (const row of rows) {
        const li = document.createElement('li');
        li.dataset.runId = row.id;
        const open = card(row);
        li.append(open);
        if (row.hasDetail) {
          open.onclick = async () => {
            if (!valid()) return;
            clearReplay();
            inspecting = row.id;
            open.setAttribute('aria-current', 'true');
            const ticket = selection;
            const selected = () => valid() && ticket === selection;
            message.textContent = t('Loading history');
            try {
              const detail = await store.get(workflowId, row.id);
              if (!selected()) return;
              if (!detail) { message.textContent = t('Detail unavailable'); return; }
              message.textContent = '';
              replay = executionReplay(detail, row, registry, lang() === 'ja' ? 'ja' : 'en', t,
                canDelete() ? w => { if (selected() && canCopy()) copy(w); } : undefined);
              placeholder.hidden = true;
              stage.append(replay.root);
              replay.updateCopy(canCopy());
              replay.focus();
            } catch (error) { if (selected()) message.textContent = t('History unavailable') + ' · ' + String(error); }
          };
        }
        if (canDelete()) {
          const remove = document.createElement('button');
          remove.type = 'button';
          remove.className = 'icon-button';
          labelButton(remove, 'trash', t('Delete'), true);
          remove.onclick = async () => {
            if (!valid() || !canDelete()) return;
            if (remove.matches(':focus')) filter.focus();
            remove.disabled = true;
            try {
              await store.delete(workflowId, row.id);
              if (!dialog.open || current().id !== workflowId) return;
              deletedDuringList.add(row.id);
              const removed = [...list.children].find(el => (el as HTMLElement).dataset.runId === row.id);
              if (removed?.matches(':focus-within') || (inspecting === row.id && replay?.root.matches(':focus-within'))) filter.focus();
              removed?.remove();
              if (inspecting === row.id) {
                // Appends defer list refresh while the replay is open.
                await refresh();
                return;
              }
              if (!list.childElementCount) message.textContent = t('No executions');
            } catch (error) { if (valid()) { message.textContent = String(error); remove.disabled = false; } }
          };
          li.append(remove);
        }
        list.append(li);
      }
    } catch (error) { if (valid()) message.textContent = t('History unavailable') + ' · ' + String(error); }
  }
  setLocale(t);
  dialog.append(header, body);
  filter.onchange = refresh;
  button.onclick = () => { button.focus(); dialog.showModal(); void refresh(); };
  close.onclick = () => dialog.close();
  dialog.onclose = () => { if (!dialog.open) clearReplay(); };
  function reset() {
    request++; clearReplay();
    dialog.close(); filter.value = ''; list.replaceChildren(); warning.textContent = '';
  }
  return { button, dialog, warning, setLocale, refresh: () => { if (inspecting === undefined) void refresh(); }, reset,
    updateCopy: () => replay?.updateCopy(canCopy()),
    failed(error: unknown) { warning.textContent = t('History unavailable') + ' · ' + String(error); },
  };
}
