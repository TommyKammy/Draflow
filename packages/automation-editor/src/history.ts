import { restoreAutomationDraft, type AutomationDefinition, type WorkflowRef } from '@draflow/automation';
import { button, el } from './controls.js';
import { openDialog } from './dialog.js';
import type { AutomationEditorElement } from './index.js';

export interface AutomationHistory {
  /** Read immutable revisions of this automation, oldest first. */
  read: () => readonly AutomationDefinition[];
  /** The host owns unsaved changes, authorization and provenance. */
  dirty: boolean;
  restore: (draft: AutomationDefinition, from: number) => void;
}

const css = `
  .history .versions { display:flex; align-items:center; gap:12px; flex-wrap:wrap }
  .history .versions select { width:auto }
  .history table { table-layout:fixed; border-collapse:collapse; width:100%; margin:20px 0; font-size:14px }
  .history th, .history td { border-bottom:1px solid var(--edge); padding:12px; text-align:left; white-space:pre-wrap }
  .history th { font-weight:600 }
  .history thead { background:var(--subtle) }
  .history td:last-child { color:var(--accent); font-weight:600 }
  .history label { display:flex; align-items:center; gap:8px; cursor:pointer }
  .history input { min-height:18px; width:18px; flex:none }
  .history .actions { display:flex; justify-content:flex-end; gap:10px; flex-wrap:wrap; margin-top:18px }
  @container (max-width:540px) { .history th, .history td { font-size:13px; padding:8px 5px } }
`;

function compare(editor: AutomationEditorElement, current: AutomationDefinition, chosen: AutomationDefinition) {
  const { events, operations } = editor.catalog;
  const table = el('table');
  table.append(el('thead', '', el('tr', '', ...['項目', '公開中 v' + current.revision, '復元元 v' + chosen.revision]
    .map(text => el('th', '', text)))));
  const rows = el('tbody');
  table.append(rows);
  function row(label: string, before?: string, after?: string) {
    if (before === after) return;
    rows.append(el('tr', '', el('th', '', label), el('td', '', before ?? 'なし'), el('td', '', after ?? 'なし')));
  }
  const event = (id?: string) => id && (events.find(e => e.id === id)?.label ?? id) + ' (' + id + ')';
  const operation = (id: string) => (operations.find(o => o.id === id)?.label ?? id) + ' (' + id + ')';
  const pin = (ref?: WorkflowRef) => {
    if (!ref) return;
    const label = editor.referenceLabel('contentDigest' in ref ? 'rule' : 'workflow', ref);
    return label + ' · v' + ref.revision + ' (' + ref.id + ')' + ('contentDigest' in ref ? '\n' + ref.contentDigest : '');
  };
  row('起点イベント', event(current.event), event(chosen.event));
  row('実行条件', pin(current.condition), pin(chosen.condition));
  const a = current.wait, b = chosen.wait;
  const delay = (ms?: number) => ms ? ms % 60000 === 0 ? ms / 60000 + '分' : ms + 'ミリ秒' : 'すぐに実行';
  row('待ち時間', delay(a?.afterMs), delay(b?.afterMs));
  row('待機対象', a?.key, b?.key);
  row('取り消しイベント', event(a?.cancel?.event), event(b?.cancel?.event));
  row('取り消し対象', a?.cancel?.key, b?.cancel?.key);
  row('取り消し条件', pin(a?.cancel?.condition), pin(b?.cancel?.condition));
  row('期限時の再判定', pin(a?.recheck), pin(b?.recheck));
  row('操作', operation(current.operation), operation(chosen.operation));
  row('ワークフロー', pin(current.workflow), pin(chosen.workflow));
  function binding(d: AutomationDefinition, id: string) {
    const arg = Object.hasOwn(d.arguments, id) && d.arguments[id];
    return arg ? 'field' in arg ? '項目　' + arg.field : '固定値　' + JSON.stringify(arg.value) : undefined;
  }
  for (const id of new Set([...Object.keys(current.arguments), ...Object.keys(chosen.arguments)]))
    row('引数　' + id, binding(current, id), binding(chosen, id));
  if (!rows.childElementCount) rows.append(el('tr', '', el('td', '', '設定の差分はありません。')));
  return table;
}

/** A restore is a request to the host. The editor only changes after host acceptance. */
export function openAutomationHistory(editor: AutomationEditorElement, host: AutomationHistory) {
  const draft = editor.definition;
  if (!draft) return;
  const { dialog, content } = openDialog(editor, '公開履歴から復元', css);
  content.classList.add('history');
  const error = el('p');
  error.role = 'alert';
  content.append(error);
  try {
    const versions = structuredClone(host.read());
    const latest = versions.at(-1);
    if (!latest) { content.append(el('p', '', '公開済みの版はまだありません。')); return; }
    if (versions.some(v => v.id !== draft.id) || latest.revision + 1 !== draft.revision) {
      error.textContent = '別の版が公開されました。下書きを確認してから再読み込みしてください。';
      return;
    }
    const select = el('select');
    select.setAttribute('aria-label', '復元する版');
    for (const v of [...versions].reverse())
      select.add(new Option('v' + v.revision + (v === latest ? '（公開中）' : ''), String(v.revision)));
    select.value = String((versions.at(-2) ?? latest).revision);
    const diff = el('div');
    const confirm = button('下書きに復元', () => {
      try {
        if (editor.hasAttribute('readonly') || (warn && !agree.checked)) return;
        const fresh = host.read();
        const source = fresh.find(v => v.revision === Number(select.value));
        if (!source || JSON.stringify(source) !== JSON.stringify(selected()) ||
            JSON.stringify(fresh.at(-1)) !== JSON.stringify(latest)) {
          error.textContent = '公開履歴が変わりました。再読み込みしてください。';
          return;
        }
        host.restore(restoreAutomationDraft(fresh, source.revision, draft), source.revision);
        dialog.close();
      } catch { error.textContent = '復元できません。元の下書きを維持しました。'; }
    });
    confirm.className = 'primary';
    const warn = host.dirty || editor.hasPendingInput;
    const agree = el('input');
    agree.type = 'checkbox';
    const selected = () => versions.find(v => v.revision === Number(select.value))!;
    function update() {
      confirm.disabled = editor.hasAttribute('readonly') || (warn && !agree.checked);
    }
    function show() {
      agree.checked = false;
      update();
      diff.replaceChildren(compare(editor, latest!, selected()));
    }
    select.onchange = show;
    agree.onchange = update;
    show();
    content.append(el('div', 'versions', el('strong', '', '復元する版'), select, '→ 下書き v' + draft.revision), diff,
      el('p', '', '公開中の版は変わりません。復元後に内容を確認して保存または公開してください。'));
    if (warn) content.append(el('label', '', agree, '未保存の変更と入力途中の内容を破棄して置き換える'));
    content.append(el('div', 'actions', button('キャンセル', () => dialog.close()), confirm));
  } catch { error.textContent = '公開履歴を読み込めません。元の下書きを維持しました。'; }
}
