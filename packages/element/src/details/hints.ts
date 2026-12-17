import { isPlainObject, MAX_TASK_HINTS, type JsonValue, type TaskHint, type WorkflowNode } from '@draflow/core';
import type { Translate } from '../locale.js';
import { literalExpression, literalExpressionMessage } from './fields.js';

const shown = 20;

/**
 * Explains a task's result from its hints, e.g. for If:
 * `Item 1 → False` / `"$json.color" equals "green" → false`, plus a note when an
 * operand was literal text that looks like an expression missing its `=`.
 */
export function renderHints(root: HTMLElement, hints: readonly TaskHint[] | undefined, node: WorkflowNode | undefined, t: Translate) {
  root.replaceChildren();
  root.hidden = !hints?.length;
  if (!hints?.length) return;
  const heading = document.createElement('h3');
  heading.textContent = t(hints.some(h => h.code === 'condition' || h.code === 'switch') ? 'Condition results' : 'Notes');
  const list = document.createElement('ol');
  for (const hint of hints.slice(0, shown)) {
    list.append(hint.code === 'condition' || hint.code === 'switch' ? condition(hint, node, t) : plain(hint));
  }
  root.append(heading, list);
  const notes = [
    hints.length > shown && t('{n} more').replace('{n}', String(hints.length - shown)),
    hints.length >= MAX_TASK_HINTS && t('Only the first {n} items are explained.').replace('{n}', String(MAX_TASK_HINTS)),
  ].filter(Boolean);
  if (notes.length) {
    const more = document.createElement('small');
    more.textContent = notes.join(' · ');
    root.append(more);
  }
}

function plain(hint: TaskHint) {
  const li = document.createElement('li');
  li.textContent = hint.message;
  return li;
}

function condition(hint: TaskHint, node: WorkflowNode | undefined, t: Translate) {
  const data = isPlainObject(hint.data) ? hint.data : undefined;
  const conditions = hint.code === 'switch' ? [] : Array.isArray(data?.conditions) ? data.conditions.filter(isPlainObject) : undefined;
  if (!data || !conditions) return plain(hint);
  const li = document.createElement('li');
  li.dataset.branch = String(data.branch ?? '');
  const title = document.createElement('strong');
  title.textContent = [t('Item') + ' ' + ((hint.itemIndex ?? 0) + 1), typeof data.branch === 'string' ? t(data.branch) : '']
    .filter(Boolean).join(' → ');
  li.append(title);
  if (!conditions.length) return li;
  if (conditions.length > 1) li.append(' (' + t(data.combinator === 'or' ? 'or' : 'and') + ')');
  const raw = rawConditions(node);
  const rows = document.createElement('ul');
  conditions.forEach((c, i) => {
    const row = document.createElement('li');
    row.dataset.passed = String(c.passed === true);
    const operator = String(c.operator);
    row.textContent = [show(c.left, 'left' in c), t(operator), ...('right' in c ? [show(c.right, true)] : [])].join(' ')
      + ' → ' + t(c.passed === true ? 'true' : 'false');
    const source = raw?.[i];
    for (const operand of [source?.left, source?.right]) {
      const literal = typeof operand === 'string' ? literalExpression(operand) : undefined;
      if (!literal) continue;
      const note = document.createElement('small');
      note.dataset.hint = 'literal-expression';
      note.textContent = literalExpressionMessage(t, literal);
      row.append(document.createElement('br'), note);
    }
    rows.append(row);
  });
  li.append(rows);
  return li;
}

function rawConditions(node: WorkflowNode | undefined) {
  const value = node?.parameters.conditions;
  const list = isPlainObject(value) && Array.isArray(value.conditions) ? value.conditions : undefined;
  return list?.map(entry => isPlainObject(entry) ? entry : undefined);
}

function show(value: JsonValue | undefined, present: boolean) {
  return present ? JSON.stringify(value) : 'undefined';
}
