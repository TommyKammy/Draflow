import {
  checkAutomationSource, runAutomationTrial, type AutomationField, type AutomationSource,
  type AutomationTrial, type TrialResult, type TrialChange, type TrialStep,
} from '@draflow/automation';
import { parseScalar } from '@draflow/rule-designer';
import { button, el, field, messages } from './controls.js';
import { openDialog } from './dialog.js';
import type { AutomationEditorElement } from './index.js';

type Values = AutomationTrial['sample']['fields'];
export interface TrialOptions {
  rules: AutomationSource['rules'];
  sample?: Values;
  start?: number;
}

const stage: Record<TrialStep['stage'], string> = {
  event: '起点イベント', wait: '待機開始', state: '状態変更', cancel: '取り消し判定', deadline: '期限時の確認', operation: '模擬応答',
};
const outcomes: Record<string, string> = {
  scheduled: '受付', waiting: '待機中', ready: '実行可能', updated: '反映', canceled: '取り消し', ignored: '対象外',
  succeeded: '成功', failed: '失敗', skipped: '見送り', stopped: '停止', simulated: '試行完了',
};
const reasons: Record<string, string> = {
  invalid_sample: 'サンプルの形式やサイズを確認してください。', invalid_input: 'イベントの入力値や引数を確認してください。',
  invalid_rule: '指定された条件の版や入力を確認してください。', invalid_definition: '下書きの設定を確認してください。',
  invalid_deadline: '期限が範囲外です。', condition_failed: '開始条件が成立しませんでした。',
  canceled: '取り消しイベントを受け取りました。', recheck_failed: '期限時の条件が成立しませんでした。',
  entry_changed: '別の入場回に変わりました。', subject_changed: '対象が変わりました。',
  different_subject: '取り消し対象が異なります。', cancel_condition_failed: '取り消し条件が成立しませんでした。',
  missing_operation_mock: '操作の模擬応答がありません。', unsupported_workflow: '指定されたワークフローの版に対応する模擬応答がありません。',
  missing_state_mock: '期限時の状態を指定してください。', missing_state: '対象がなくなりました。',
  invalid_mock: '模擬応答の形式を確認してください。', unsupported_step: '対応していない変更です。',
  too_large: '試行データ全体を 512 KiB 以下にしてください。', string_too_long: '長い文字列を短くしてください。',
  too_deep: '入れ子が深すぎます。', lone_surrogate: '不正な文字が含まれています。',
  mock_failed: '模擬応答が失敗を返しました。', invalid_timeline: '時刻の順序を確認してください。',
};
const condition = { true: '成立', false: '不成立', skipped: '未評価', invalid: '無効' };
const clock = new Intl.DateTimeFormat('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
const time = (at: number) => Number.isFinite(new Date(at).valueOf()) ? clock.format(at) : String(at);

function select(options: [string, string][]) {
  const node = el('select');
  for (const [value, label] of options) node.add(new Option(label, value));
  return node;
}

function inputs(box: HTMLElement, fields: readonly AutomationField[], sample: Values, prefix: string) {
  const read = fields.map(f => {
    const choices = f.choices ?? (f.type === 'boolean' ? [{ value: true, label: 'はい' }, { value: false, label: 'いいえ' }] : undefined);
    const node = choices ? select(choices.map((c, i) => [String(i), c.label]))
      : f.type === 'string' ? el('textarea') : el('input');
    const value = Object.hasOwn(sample, f.id) ? sample[f.id] : undefined;
    if (node instanceof HTMLSelectElement) {
      if (!f.required) node.add(new Option('未指定', ''), 0);
      const i = choices!.findIndex(c => c.value === value);
      node.value = i >= 0 ? String(i) : f.required ? '0' : '';
    } else {
      node.value = String(value ?? (f.type === 'number' && f.required ? 1 : ''));
      if (node instanceof HTMLTextAreaElement) node.rows = Math.min(4, node.value.split('\n').length);
      if (f.type === 'number') node.inputMode = 'decimal';
    }
    const control = field(prefix + f.label, '/trial/' + prefix + f.id, node);
    let empty: HTMLInputElement | undefined;
    if (!f.required && !choices && f.type === 'string') {
      empty = el('input');
      empty.type = 'checkbox';
      empty.checked = value === '';
      empty.setAttribute('aria-label', prefix + f.label + 'を空文字として渡す');
      const option = el('label', 'empty-value', empty, '空文字として渡す');
      option.hidden = !!node.value;
      node.oninput = () => { option.hidden = !!node.value; };
      box.append(el('div', '', control, option));
    } else box.append(control);
    return (values: Values) => {
      if (!node.value && !f.required && !empty?.checked) return;
      if (choices) values[f.id] = choices[Number(node.value)]!.value;
      else if (f.type === 'number') {
        const parsed = parseScalar(node.value, 'number');
        if (!parsed.ok || typeof parsed.value !== 'number') throw Error(f.label + 'には数値を入力してください。');
        values[f.id] = parsed.value;
      } else {
        // Textareas normalize line endings. Preserve the original sample until edited.
        values[f.id] = typeof value === 'string' && node.value === value.replace(/\r\n?/g, '\n') ? value : node.value;
      }
    };
  });
  return () => {
    const values: Values = {};
    for (const fill of read) fill(values);
    return values;
  };
}

const css = `
  .trial { display:grid; grid-template-columns:1fr 1fr; gap:24px }
  .trial .inputs { display:grid; gap:12px }
  .trial .fields { gap:10px }
  .trial textarea { width:100% }
  .trial .empty-value { display:flex; align-items:center; gap:5px; font-size:13px; color:var(--muted) }
  .trial .empty-value input { min-height:16px; width:16px; margin:6px 0 }
  .trial .actions { display:flex; flex-wrap:wrap; gap:8px }
  .trial .result { background:var(--subtle); border-radius:10px; padding:18px; align-self:start }
  .trial .summary { font-size:18px; font-weight:650; color:var(--accent) }
  .trial ol { list-style:none; margin:16px 0; padding:0 }
  .trial li { position:relative; padding:0 0 16px 18px; border-left:1px solid var(--edge); margin-left:5px }
  .trial li:last-child { padding-bottom:0; border:0 }
  .trial li::before { content:''; position:absolute; width:9px; height:9px; top:6px; left:-5px; border-radius:50%; background:var(--accent) }
  .trial li small { display:block; color:var(--muted); font-variant-numeric:tabular-nums }
  .trial dl { display:grid; grid-template-columns:1fr 1.6fr; margin:10px 0; gap:6px }
  .trial dd { margin:0; white-space:pre-wrap; font-weight:600 }
  .trial .plan { border-top:1px solid var(--edge); padding-top:14px }
  @container (max-width:720px) { .trial { grid-template-columns:1fr } }
`;

/** Runs a detached snapshot. Only host-provided sample data enters the interpreter. */
export function openAutomationTrial(editor: AutomationEditorElement, options: TrialOptions) {
  const draft = editor.definition;
  if (!draft) return;
  const catalog = editor.catalog;
  const { content, dialog } = openDialog(editor, '下書きを試す', css);
  const check = checkAutomationSource({ definition: draft, catalog, rules: options.rules });
  if (!editor.hasPendingInput && check.issues.some(i => i.reason === 'invalid_rule' || i.reason === 'incompatible_rule_input')) {
    const labels: Record<string, string> = { '/condition': '開始条件', '/wait/recheck': '再判定', '/wait/cancel/condition': '取り消し条件' };
    for (const issue of check.issues)
      content.append(el('p', '', (labels[issue.path] ?? issue.path) + '　' + messages[issue.reason]));
    return;
  }
  if (editor.hasPendingInput || !check.ok) {
    content.append(el('p', '', '未確定の入力や設定エラーを修正してから試してください。'));
    return;
  }
  const event = catalog.events.find(e => e.id === draft.event)!;
  const operation = catalog.operations.find(o => o.id === draft.operation)!;
  const { wait } = draft;
  const cancel = catalog.events.find(e => e.id === wait?.cancel?.event);
  const box = el('div', 'inputs');
  const result = el('div', 'result');
  result.setAttribute('aria-live', 'polite');
  result.append(el('h4', '', '試行結果'), el('p', '', '実際の送信・予約は行いません。'));
  content.append(el('div', 'trial', box, result));
  const start = el('input');
  start.type = 'datetime-local';
  const initial = new Date(options.start ?? Date.now());
  if (options.start === undefined) initial.setHours(10, 0);
  start.value = new Date(initial.getTime() - initial.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const response = select([['succeeded', '成功'], ['failed', '失敗'], ['none', '応答なし']]);
  const fields = el('div', 'fields');
  const values = inputs(fields, event.fields, options.sample ?? {}, '起点の');
  box.append(el('strong', '', event.label), fields, field('開始時刻', '/trial/start', start));
  const scenario = select([['same', '変更なし'], ['change', '状態を変更'], ['new', '再入場']]);
  if (cancel) scenario.add(new Option(cancel.label, 'cancel'));
  const changeTime = el('input');
  changeTime.type = 'number';
  changeTime.min = '0';
  changeTime.value = String(Math.min(30, (wait?.afterMs ?? 0) / 120000));
  const changed = el('div', 'fields');
  const when = field('変更までの分数', '/trial/at', changeTime);
  const elapsed = el('input');
  elapsed.type = 'number';
  elapsed.min = '0';
  elapsed.value = '0';
  let nextValues = values;
  function configure() {
    changed.replaceChildren();
    when.hidden = scenario.value === 'same';
    if (when.hidden || !wait) return;
    const signal = scenario.value === 'cancel' && cancel;
    let defaults: Values;
    try { defaults = values(); } catch { defaults = {}; }
    if (signal && wait.cancel) defaults[wait.cancel.key] = defaults[wait.key] ?? '';
    nextValues = inputs(changed, signal ? signal.fields : event.fields, defaults, signal ? '取り消し時の' : '変更後の');
  }
  scenario.onchange = configure;
  if (wait) {
    configure();
    box.append(field('待機中のイベント', '/trial/change', scenario), when, changed);
  }
  const actions = el('div', 'actions');
  box.append(field('模擬応答', '/trial/mock', response));
  if (wait) box.append(field('仮想時計の経過分数', '/trial/elapsed', elapsed));
  const run = button(wait ? '指定時刻で試す' : '試行する', () => void simulate(false));
  const advance = button('期限まで進める', () => void simulate(true));
  (wait ? advance : run).className = 'primary';
  actions.append(run);
  if (wait) actions.append(advance);
  box.append(actions);
  let generation = 0;
  let previous = '';
  box.oninput = () => {
    generation++;
    result.replaceChildren(el('p', '', '設定が変わりました。もう一度試してください。'));
  };
  function minutes(node: HTMLInputElement) {
    const ms = Math.round(node.valueAsNumber * 60000);
    if (!Number.isSafeInteger(ms) || ms < 0) throw Error('経過分数は0以上で入力してください。');
    return ms;
  }
  async function simulate(toDeadline: boolean) {
    if (!draft) return;
    const token = ++generation;
    try {
      const occurredAt = new Date(start.value).getTime();
      if (!Number.isFinite(occurredAt)) throw Error('開始時刻を入力してください。');
      const entryId = 'sample-entry';
      const sample = { event: event.id, eventId: entryId, occurredAt, fields: values() };
      const changes: TrialChange[] = [];
      if (wait) {
        changes.push({ at: occurredAt, kind: 'state', current: { entryId, fields: sample.fields } });
        if (scenario.value !== 'same') {
          const at = occurredAt + minutes(changeTime);
          if (scenario.value === 'cancel') changes.push({ at, kind: 'cancel', signal: { entryId, event: cancel!.id, fields: nextValues() } });
          else changes.push({ at, kind: 'state', current: {
            entryId: scenario.value === 'new' ? 'new-entry' : entryId, fields: nextValues(),
          } });
        }
      }
      const duration = toDeadline && wait ? wait.afterMs : minutes(elapsed);
      if (toDeadline) elapsed.value = String(duration / 60000);
      const request: AutomationTrial = {
        source: { catalog, definition: draft, rules: options.rules }, sample, changes, until: occurredAt + duration,
        ...(response.value !== 'none' && { mock: {
          operation: operation.id, result: response.value === 'failed' ? 'failed' : 'succeeded',
          ...(draft.workflow && { workflow: draft.workflow }),
        } }),
      };
      // JSON removes aliases between the catalog, pins, sample and latest-state fixture.
      const report = await runAutomationTrial(JSON.parse(JSON.stringify(request)));
      if (token !== generation || !dialog.open) return;
      render(report, request.until);
    } catch (error) {
      if (token === generation) result.replaceChildren(el('p', '', error instanceof Error ? error.message : '入力を確認してください。'));
    }
  }

  function render(report: TrialResult, until: number) {
    const summary = outcomes[report.status] + ' · 操作予定 ' + (report.planned ? 1 : 0) + '件';
    result.replaceChildren(el('div', 'summary', summary), el('p', '', '実際の送信 0件 · 本番予約 0件'));
    if (previous) result.append(el('p', '', '前回　' + previous));
    previous = summary + '（' + (scenario.selectedOptions[0]?.text ?? '') + '）';
    result.append(el('p', '', '仮想時計　' + time(until)));
    if (wait && report.dueAt !== undefined) result.append(el('strong', '', '待機期限　' + time(report.dueAt)));
    const list = el('ol');
    let initialState = true;
    for (const step of report.path) {
      // The first state fixture seeds the sample. Only later entries are user changes.
      if (step.stage === 'state' && initialState && step.outcome === 'updated') { initialState = false; continue; }
      const row = el('li', '', el('small', '', time(step.at)), stage[step.stage] + ' · ' + (outcomes[step.outcome] ?? step.outcome));
      for (const item of step.conditions ?? []) {
        const fields = step.stage === 'cancel' && cancel ? cancel.fields : event.fields;
        const name = fields.find(f => f.id === item.field)?.label ?? item.field ?? item.op;
        row.append(el('small', '', name + '　' + condition[item.result]));
      }
      if (step.reason && step.reason !== report.reason) row.append(el('small', '', reasons[step.reason] ?? step.reason));
      list.append(row);
    }
    result.append(list);
    if (report.planned) {
      const args = el('dl');
      for (const [id, value] of Object.entries(report.planned.input)) {
        const arg = operation.arguments.find(a => a.id === id);
        const choice = arg?.choices?.find(c => c.value === value);
        const display = value === '' ? '""' : String(value);
        args.append(el('dt', '', arg?.label ?? id), el('dd', '', choice ? choice.label + '（' + display + '）' : display));
      }
      result.append(el('div', 'plan', el('strong', '', operation.label + ' · ' + time(report.planned.at)), args));
    }
    if (report.reason) {
      const note = el('p', '', (report.status === 'stopped' && report.planned ? '操作で停止　' : '') + (reasons[report.reason] ?? report.reason));
      if (report.issue) {
        const { path, reason } = report.issue;
        if (reason !== report.reason) note.append(' ', reasons[reason] ?? reason);
        if (path) note.append(' ', el('code', '', path));
      }
      if (report.status === 'stopped') note.role = 'alert';
      result.append(note);
    }
  }
}
