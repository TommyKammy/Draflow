import type { AutomationIssue } from '@draflow/automation';

export function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', ...children: (Node | string)[]) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

export function button(label: string, action: () => void) {
  const node = el('button', '', label);
  node.type = 'button';
  node.onclick = action;
  return node;
}

type Control = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement | HTMLButtonElement;
export function field(label: string, path: string, control: Control) {
  control.dataset.focus = path;
  control.setAttribute('aria-label', label);
  const error = el('span', 'reason');
  error.id = 'error' + path;
  error.hidden = true;
  const box = el('label', 'field', el('span', '', label), control, error);
  box.dataset.path = path;
  return box;
}

/** Option indexes retain the original scalar (including false, 0 and the empty string). */
export function pick<T>(
  label: string, path: string, options: readonly { label: string; value: T }[],
  selected: T | undefined, set: (value: T | undefined) => void, empty?: string,
) {
  const control = el('select');
  const index = options.findIndex(o => o.value === selected);
  const missing = index < 0 && selected !== undefined;
  const placeholder = new Option(empty ?? '選んでください', '');
  placeholder.disabled = !empty;
  if (empty || index < 0) control.add(placeholder);
  if (missing) {
    const stale = new Option('現在は選べません（' + String(selected) + '）', 'missing');
    stale.disabled = true;
    control.add(stale);
  }
  options.forEach((o, i) => control.add(new Option(o.label, String(i))));
  control.value = missing ? 'missing' : index < 0 ? '' : String(index);
  control.onchange = () => set(control.value === '' ? undefined : options[Number(control.value)]!.value);
  return field(label, path, control);
}

export const messages: Record<AutomationIssue['reason'], string> = {
  required: 'この項目を設定してください。',
  invalid_type: '型が合いません。値または項目を選び直してください。',
  invalid_value: '値が無効です。設定を見直してください。',
  unknown_property: 'この版では扱えない設定があります。',
  unknown_event: '利用できるイベントを選んでください。',
  unknown_operation: '利用できる操作を選んでください。',
  unknown_field: '利用できる入力項目を選んでください。',
  unknown_argument: 'この操作から削除された引数です。',
  invalid_rule: '参照する条件の版と定義を確認してください。',
  incompatible_rule_input: '条件が必要とする入力項目とイベントの型を確認してください。',
  unknown_rule: '条件の版が利用できません。選び直してください。',
  unknown_workflow: 'ワークフローの版を選び直してください。',
  optional_field: '値が必ず入る項目を選んでください。',
  choice_mismatch: '選択肢が一致しません。現在使える値を選んでください。',
  invalid_binding: '固定値か入力項目のどちらかを指定してください。',
  command_too_large: '固定値と必ず含まれる引数だけで 4 KiB を超えています。',
};

/** Associate issues with their nearest visible control, including stale host references. */
export function showIssues(root: ShadowRoot, issues: AutomationIssue[], pending: Map<string, string>) {
  const fields = new Map<string, HTMLElement>();
  for (const label of root.querySelectorAll<HTMLElement>('[data-path]')) {
    fields.set(label.dataset.path!, label);
    label.querySelector('.reason')!.setAttribute('hidden', '');
    const input = label.querySelector('[data-focus]')!;
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  }
  const other: string[] = [];
  const errors = new Map(pending);
  for (const { path, reason } of issues) {
    if (!errors.has(path)) errors.set(path, messages[reason]);
  }
  for (const [path, message] of errors) {
    let key = path;
    while (key && !fields.has(key)) key = key.slice(0, key.lastIndexOf('/'));
    const label = fields.get(key);
    if (!label) {
      other.push(path + ' ' + message);
      continue;
    }
    const error = label.querySelector<HTMLElement>('.reason')!;
    if (!error.hidden) continue;
    error.hidden = false;
    error.textContent = message;
    const input = label.querySelector('[data-focus]')!;
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', error.id);
  }
  return other;
}
