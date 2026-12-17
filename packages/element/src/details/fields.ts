import { bindCompletion } from './completion-view.js';
import type { CompletionData } from './completion.js';
import type { Translate } from '../locale.js';
import { insertJsonMapping, insertMapping, type Mapping } from './mapping.js';
import { isPlainObject, isParameterVisible, type ExpressionEngine, type JsonObject, type JsonValue,
  type NodeType, type ParamSchema, type ParamValue, type WorkflowNode } from '@draflow/core';

export function button(name: string, action: () => void) {
  const el = document.createElement('button');
  el.type = 'button';
  el.textContent = name;
  el.onclick = action;
  return el;
}
export function group(title: string) {
  const el = document.createElement('fieldset');
  const legend = document.createElement('legend');
  legend.textContent = title;
  el.append(legend);
  return el;
}
type Values = Record<string, ParamValue>;
interface Context {
  t: Translate;
  expression: ExpressionEngine;
  completion(): CompletionData;
  previews: (() => void)[];
  preview(value: JsonValue): { text: string; type?: string };
  node: WorkflowNode;
  type: NodeType;
  modes: Map<string, { fixed: ParamValue; expression: ParamValue }>;
  canRedraw(removing?: HTMLElement): boolean;
  mapping?: () => Mapping | undefined;
  insertAtCursor?: () => boolean;
  dragging?: () => boolean;
  changed(redraw: boolean, control?: HTMLElement): void;
}

const operators = ['equals', 'notEquals', 'contains', 'notContains', 'startsWith', 'endsWith', 'regex',
  'gt', 'gte', 'lt', 'lte', 'isEmpty', 'isNotEmpty', 'isTrue', 'isFalse', 'exists', 'notExists'];
const options = (values: string[]) => values.map(value => ({ value, label: value }));

export function renderFields(parent: HTMLElement, schemas: ParamSchema[], values: Values, ctx: Context, path: (string | number)[] = []) {
  for (const field of schemas) {
    if (field.type === 'hidden' || !isParameterVisible(field, ctx.node, ctx.type)) continue;
    const key = [...path, field.name];
    const currentValue = () => values[field.name] === undefined ? field.default : values[field.name];
    const value = currentValue();
    const expressions = !field.noExpression && !field.literal;
    const expressionValue = expressions && typeof value === 'string' && value.startsWith('=');
    function write(next: ParamValue, redraw = false, control?: HTMLElement) {
      if (next === undefined) delete values[field.name];
      else values[field.name] = next;
      ctx.changed(redraw, control);
    }
    if (field.type === 'notice' || field.type === 'callout' || field.type === 'resourceLocator') {
      const note = document.createElement('p');
      note.textContent = [field.label, field.description, field.type === 'resourceLocator' && JSON.stringify(value)].filter(Boolean).join(' · ');
      parent.append(note);
      continue;
    }
    if (field.type === 'filter' && !expressionValue) {
      const combinators = field.allowedCombinators ?? ['and', 'or'];
      const conditionFields: ParamSchema[] = [
        { name: 'left', label: 'Left', type: 'string' },
        { name: 'operator', label: 'Operator', type: 'select', options: options(operators), default: 'equals' },
        { name: 'right', label: 'Right', type: 'string' },
      ];
      const box = group(ctx.t(field.label));
      const data = structuredClone(isPlainObject(value) ? value : { combinator: combinators[0] ?? 'and', conditions: [] });
      renderFields(box, [
        { name: 'combinator', label: 'Combine', type: 'select', options: options(combinators), default: combinators[0] ?? 'and' },
        { name: 'conditions', label: 'Conditions', type: 'fixedCollection', multiple: true, fields: conditionFields,
          ...(field.maxConditions !== undefined && { max: field.maxConditions }) },
      ], data, { ...ctx, changed: (redraw, control) => write(data, redraw, control) }, key);
      parent.append(box);
      continue;
    }
    if ((field.type === 'collection' || field.type === 'fixedCollection') && !expressionValue) {
      const box = group(ctx.t(field.label));
      parent.append(box);
      if (field.type === 'collection' || !field.multiple) {
        const data = structuredClone(isPlainObject(value) ? value : {});
        renderFields(box, field.fields, data, { ...ctx, changed: (redraw, control) => write(data, redraw, control) }, key);
        continue;
      }
      const wrapped = isPlainObject(value) && Array.isArray(value.values);
      const raw = wrapped ? value.values : value;
      const rows: JsonValue[] = structuredClone(Array.isArray(raw) ? raw : isPlainObject(raw) ? [raw] : []);
      function update(redraw: boolean, control?: HTMLElement) { write(wrapped ? { ...value as JsonObject, values: rows } : rows, redraw, control); }
      rows.forEach((row, i) => {
        const item = group(String(i + 1));
        if (isPlainObject(row)) renderFields(item, field.fields, row, { ...ctx, changed: update }, [...key, i]);
        const remove = button(ctx.t('Remove'), () => {
          if (!ctx.canRedraw(item)) return;
          rows.splice(i, 1);
          ctx.modes.clear();
          update(true);
        });
        remove.disabled = rows.length <= (field.min ?? 0);
        item.append(remove);
        box.append(item);
      });
      const add = button(ctx.t('Add row'), () => {
        if (!ctx.canRedraw()) return;
        const row: JsonObject = {};
        for (const f of field.fields) if (f.default !== undefined) row[f.name] = structuredClone(f.default);
        rows.push(row);
        update(true);
      });
      add.disabled = rows.length >= (field.max ?? Infinity);
      box.append(add);
      continue;
    }

    // Each field gets a wrapper so its label, mode toggle, preview and insert button stay together.
    const wrapper = document.createElement('div');
    wrapper.className = 'field';
    wrapper.dataset.type = field.type;
    parent.append(wrapper);
    const label = document.createElement('label');
    label.append(ctx.t(field.label));
    // Small controls shown beside the label: the fixed/expression toggle and the suggestions trigger.
    const tools = document.createElement('span');
    tools.className = 'field-tools';
    wrapper.append(label, tools);
    const constrained = ['select', 'multiSelect', 'number', 'boolean'].includes(field.type);
    const stringMode = expressions && (field.type === 'text' ||
      (field.type === 'string' && !field.password && !field.requiresDataPath));
    const modeKey = JSON.stringify(key);
    if (constrained && expressions) {
      const toggle = button(ctx.t(expressionValue ? 'Fixed' : 'Expression'), () => {
        if (!ctx.canRedraw()) return;
        const saved = ctx.modes.get(modeKey) ?? { fixed: field.default, expression: undefined };
        const current = currentValue();
        if (expressionValue) saved.expression = current;
        else saved.fixed = current;
        ctx.modes.set(modeKey, saved);
        write(expressionValue ? saved.fixed : saved.expression ?? '={{ ' + JSON.stringify(current ?? '') + ' }}', true);
      });
      toggle.setAttribute('aria-label', ctx.t(field.label) + ' · ' + toggle.textContent);
      toggle.className = 'mode-toggle';
      tools.append(toggle);
    }
    function bindMapping(control: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement) {
      const dataPath = field.type === 'string' ? field.requiresDataPath : undefined;
      if (!ctx.mapping || (!expressions && !dataPath)) return;
      function insert() {
        const source = ctx.mapping?.();
        if (!source || !ctx.canRedraw()) return;
        const current = currentValue();
        const text = control.value;
        let range: [number, number] | undefined;
        if (ctx.insertAtCursor?.()) {
          const start = 'selectionStart' in control ? control.selectionStart : null;
          const end = 'selectionEnd' in control ? control.selectionEnd : null;
          range = [start ?? text.length, end ?? text.length];
        }
        if (field.type === 'json' && range && !text.startsWith('=')) {
          const json = insertJsonMapping(source, text, range);
          if (json === undefined || jsonIssue(JSON.parse(json), ctx.expression)) {
            control.setCustomValidity(ctx.t('Select a JSON value or place the cursor inside a string or empty container.'));
            control.reportValidity(); control.setCustomValidity('');
            return;
          }
          control.value = json;
          control.dispatchEvent(new Event('input', { bubbles: true }));
          return;
        }
        const next = insertMapping(source, text, constrained && !expressionValue ? undefined : range, dataPath);
        if (!dataPath && ctx.expression.validate(next).length) {
          control.setCustomValidity(ctx.t('Choose an insertion point outside the expression.'));
          control.reportValidity(); control.setCustomValidity('');
          return;
        }
        if ((constrained && !expressionValue) || (stringMode && !text.startsWith('='))) {
          ctx.modes.set(modeKey, { fixed: current, expression: next });
        }
        write(next, true);
      }
      const apply = button(ctx.t('Insert'), insert);
      apply.className = 'insert-mapping';
      apply.setAttribute('aria-label', ctx.t('Insert into') + ' ' + ctx.t(field.label));
      wrapper.append(apply);
      if (field.type === 'json') {
        const add = button(ctx.t('Add property'), () => {
          const source = ctx.mapping?.();
          if (!source || !ctx.canRedraw()) return;
          const object = currentValue() ?? {};
          const name = String(source.path.at(-1));
          const expression = insertMapping(source, '');
          if (!isPlainObject(object) || Object.hasOwn(object, name) || ctx.expression.validate(expression).length) {
            control.setCustomValidity(ctx.t('Choose a JSON object without a property of this name.'));
            control.reportValidity(); control.setCustomValidity('');
            return;
          }
          control.value = JSON.stringify({ ...object, [name]: expression }, null, 2);
          control.dispatchEvent(new Event('input', { bubbles: true }));
        });
        add.className = 'insert-mapping';
        add.setAttribute('aria-label', ctx.t(field.label) + ' · ' + ctx.t('Add property'));
        tools.append(add);
      }
      control.ondragover = e => { if (ctx.dragging?.()) e.preventDefault(); };
      control.ondrop = e => {
        if (ctx.dragging?.()) { e.preventDefault(); insert(); }
      };
    }
    if (!expressionValue && (field.type === 'select' || field.type === 'multiSelect') && Array.isArray(field.options)) {
      const select = document.createElement('select');
      select.name = field.name;
      select.setAttribute('aria-label', ctx.t(field.label));
      select.multiple = field.type === 'multiSelect';
      if (!select.multiple && value === undefined) select.add(new Option('—', ''));
      for (const choice of field.options) {
        const option = new Option(ctx.t(choice.label), choice.value);
        option.disabled = choice.disabled ?? false;
        option.selected = Array.isArray(value) ? value.includes(choice.value) : choice.value === value;
        select.add(option);
      }
      select.required = field.required ?? false;
      select.onchange = () => write(select.multiple ? [...select.selectedOptions].map(o => o.value) : select.value);
      label.append(select);
      bindMapping(select);
      continue;
    }

    const text = field.type === 'text' || field.type === 'json' || field.type === 'code'
      ? document.createElement('textarea') : document.createElement('input');
    text.name = field.name;
    if (text instanceof HTMLInputElement) {
      if (field.type === 'boolean' && !expressionValue) { text.type = 'checkbox'; text.checked = value === true; }
      if (field.type === 'number' && !expressionValue) {
        text.type = 'number'; text.step = field.precision === undefined ? 'any' : String(10 ** -field.precision);
        if (field.min !== undefined) text.min = String(field.min);
        if (field.max !== undefined) text.max = String(field.max);
      }
      if (field.type === 'string' && field.password) text.type = 'password';
    }
    text.required = (field.required ?? false) && text.type !== 'checkbox';
    text.placeholder = field.placeholder ?? '';
    text.value = field.type === 'json' && !expressionValue ? JSON.stringify(value, null, 2) ?? '' : String(value ?? '');
    let jsonPreview = field.type === 'json' && !expressionValue ? value : undefined;
    const preview = document.createElement('small');
    function updatePreview(source: JsonValue) {
      const result = ctx.preview(source);
      preview.textContent = result.text;
      if (result.type) preview.dataset.type = result.type;
      else delete preview.dataset.type;
    }
    function refreshPreview() {
      if (!text.validity.valid || !expressions) return;
      if (text.value.startsWith('=')) { updatePreview(text.value); literalNote(text.value); }
      else if (jsonPreview !== undefined && text.value.includes('"=')) updatePreview(jsonPreview);
    }
    ctx.previews.push(refreshPreview);
    function read() {
      delete preview.dataset.type;
      delete preview.dataset.hint;
      text.setCustomValidity('');
      text.removeAttribute('aria-invalid');
      try {
        const source = text.value;
        let next: ParamValue = source;
        if (text instanceof HTMLInputElement && text.type === 'checkbox') next = text.checked;
        else if (text instanceof HTMLInputElement && text.type === 'number') next = source ? text.valueAsNumber : undefined;
        else if (source.startsWith('=') && expressions) {
          const issue = ctx.expression.validate(source)[0];
          if (issue) throw new Error(issue.message);
          updatePreview(source);
        } else if (field.type === 'json') {
          next = source ? JSON.parse(source) as JsonValue : undefined;
          const issue = expressions && jsonIssue(next, ctx.expression);
          if (issue) throw new Error(issue);
          jsonPreview = next;
        }
        literalNote(source);
        if (field.type === 'json' && !source.startsWith('=')) refreshPreview();
        if (text.validity.valid || (text.validity.valueMissing && !text.validity.badInput)) write(next, false, text);
        else text.setAttribute('aria-invalid', 'true');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        text.setCustomValidity(message);
        text.setAttribute('aria-invalid', 'true');
        preview.textContent = message;
      }
    }
    // Replaces the preview with advice when the value would be used as literal text.
    function literalNote(source: string) {
      const note = expressions && field.type !== 'json' ? literalExpression(source) : undefined;
      if (note) {
        preview.textContent = literalExpressionMessage(ctx.t, note);
        preview.dataset.hint = 'literal-expression';
        delete preview.dataset.type;
        return;
      }
      delete preview.dataset.hint;
      if (!source.startsWith('=')) preview.textContent = '';
    }
    const issue = expressions && (expressionValue || field.type === 'json') && jsonIssue(value, ctx.expression);
    if (issue) {
      text.setCustomValidity(issue); text.setAttribute('aria-invalid', 'true');
      preview.textContent = issue;
    } else {
      if (typeof value === 'string') literalNote(value);
      refreshPreview();
    }
    const toggle = stringMode ? button('', () => {
      if (!ctx.canRedraw()) return;
      const saved = ctx.modes.get(modeKey) ?? { fixed: field.default, expression: undefined };
      const source = text.value;
      const note = literalExpression(source);
      const fixed = source.startsWith('=') && !note;
      if (fixed) {
        saved.expression = source;
        text.value = String(saved.fixed ?? '');
      } else {
        const restore = saved.fixed === source ? saved.expression : undefined;
        saved.fixed = source;
        const converted = note?.kind === 'wrap' ? note.suggestion : note ? '=' + source : '={{ ' + JSON.stringify(source) + ' }}';
        text.value = String(restore ?? converted);
      }
      ctx.modes.set(modeKey, saved);
      text.focus();
      if (!fixed && text.value.startsWith('={{ ') && text.value.endsWith(' }}')) text.setSelectionRange(4, text.value.length - 3);
      text.dispatchEvent(new Event('input', { bubbles: true }));
    }) : undefined;
    if (toggle) { toggle.className = 'mode-toggle'; tools.append(toggle); }
    const markExpression = () => {
      const active = expressions && text.value.startsWith('=');
      wrapper.classList.toggle('expression', active);
      if (toggle) {
        toggle.textContent = ctx.t(active && !literalExpression(text.value) ? 'Fixed' : 'Expression');
        toggle.setAttribute('aria-label', ctx.t(field.label) + ' · ' + toggle.textContent);
      }
    };
    markExpression();
    text.oninput = () => { read(); markExpression(); };
    label.append(text);
    if (expressions && (text instanceof HTMLTextAreaElement || text.type === 'text')) {
      bindCompletion(text, wrapper, ctx.completion, ctx.t, tools);
    }
    wrapper.append(preview);
    bindMapping(text);
  }
}

function jsonIssue(value: ParamValue, expression: ExpressionEngine): string | undefined {
  if (typeof value === 'string') return expression.validate(value)[0]?.message;
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) {
      const issue = jsonIssue(child, expression);
      if (issue) return issue;
    }
  }
  return undefined;
}

export type LiteralExpression = { kind: 'prefix' } | { kind: 'wrap'; suggestion: string };

const reference = /^\s*(\$(json|input|node|vars|now|today|execution|workflow|itemIndex|runIndex)\b|\$\()/;

/**
 * Detects a value meant as an expression that will be used as literal text:
 * a template like `Hi {{ $json.name }}` missing its leading `=` (`prefix`), or a bare
 * reference like `$json.color` or `=$json.color` that also needs `{{ }}` (`wrap`).
 */
export function literalExpression(source: string): LiteralExpression | undefined {
  const prefixed = source.startsWith('=');
  const body = prefixed ? source.slice(1) : source;
  if (body.includes('{{')) return !prefixed && /\{\{[\s\S]*\}\}/.test(body) ? { kind: 'prefix' } : undefined;
  return reference.test(body) ? { kind: 'wrap', suggestion: '={{ ' + body.trim() + ' }}' } : undefined;
}

export const literalPrefixNote = 'This is used as plain text. Start with = to evaluate it as an expression.';
export const literalWrapNote = 'This is used as plain text. To evaluate it, write {expr}.';

export function literalExpressionMessage(t: Translate, note: LiteralExpression) {
  return note.kind === 'prefix' ? t(literalPrefixNote) : t(literalWrapNote).replace('{expr}', note.suggestion);
}
