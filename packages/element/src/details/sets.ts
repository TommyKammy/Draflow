import type { Translate } from '../locale.js';
import { isPlainObject, type JsonValue, type NodeType, type ParamSchema, type ParamValue, type ParameterSet } from '@draflow/core';

/**
 * Parameter sets (ADR 0006 §6): a node type names parameters that are filled in together,
 * and the host lists the entries to choose from, such as its published rules for the
 * Rule Evaluate node. The editor never runs the node type's code for this, and never
 * depends on what the entries mean: it checks each entry against the declared fields and
 * writes all of a set's parameters at once.
 */

/** What the editor asks the host for: the entries of one parameter set of one node type. */
export interface ParameterSetRequest {
  nodeType: string;
  typeVersion: number;
  set: string;
}

/** One entry the host lists: a value for every parameter of the set. */
export interface ParameterSetEntry {
  label: string;
  description?: string;
  values: Record<string, JsonValue>;
}

export type ParameterSetLoader = (request: ParameterSetRequest) =>
  readonly ParameterSetEntry[] | Promise<readonly ParameterSetEntry[]>;

type List = { state: 'loading' } | { state: 'failed' } | { state: 'done'; entries: ParameterSetEntry[]; ignored: number };

/** The host's lists, read once per opened node and dropped when the host's loader changes. */
export function parameterSetLists(loader: () => ParameterSetLoader | undefined, loaded: () => void) {
  const lists = new Map<string, List>();
  let generation = 0;
  return {
    reset() { lists.clear(); generation++; },
    get(type: NodeType, set: ParameterSet): List | undefined {
      const load = loader();
      if (!load) return undefined;
      const key = JSON.stringify([type.type, type.version, set.name]);
      const known = lists.get(key);
      if (known) return known;
      const current = generation;
      const list: List = { state: 'loading' };
      lists.set(key, list);
      const settle = (next: List) => {
        if (current !== generation) return;
        lists.set(key, next);
        loaded();
      };
      // The host is called after this render, and an answer for an older list is ignored.
      Promise.resolve()
        .then(() => load({ nodeType: type.type, typeVersion: type.version, set: set.name }))
        .then(value => settle(readEntries(value, type, set)), () => settle({ state: 'failed' }));
      return list;
    },
  };
}

/** The usable entries of what the host returned; `ignored` counts the others. */
export function readEntries(value: unknown, type: NodeType, set: ParameterSet): List {
  if (!Array.isArray(value)) return { state: 'failed' };
  const fields = new Map(type.parameters.map(field => [field.name, field]));
  const entries: ParameterSetEntry[] = [];
  let ignored = 0;
  for (const item of value) {
    const values = isPlainObject(item) ? item.values : undefined;
    const usable = isPlainObject(item) && typeof item.label === 'string' && item.label !== '' &&
      (item.description === undefined || typeof item.description === 'string') && isPlainObject(values) &&
      Object.keys(values).length === set.parameters.length &&
      set.parameters.every(name => Object.hasOwn(values, name) && fits(fields.get(name), values[name]));
    if (!usable) { ignored++; continue; }
    const entry: ParameterSetEntry = { label: item.label as string, values: structuredClone(values) as Record<string, JsonValue> };
    if (typeof item.description === 'string') entry.description = item.description;
    entries.push(entry);
  }
  return { state: 'done', entries, ignored };
}

/** Whether a host value can stand in a field as it is: no string in it, at any depth, is an expression. */
function fits(field: ParamSchema | undefined, value: unknown): boolean {
  if (!field) return false;
  switch (field.type) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) && (field.min === undefined || value >= field.min) &&
        (field.max === undefined || value <= field.max) && onStep(value, field.min ?? 0, field.precision);
    case 'boolean':
      return typeof value === 'boolean';
    case 'select':
      return typeof value === 'string' && (value !== '' || !field.required) && !value.startsWith('=') &&
        (!Array.isArray(field.options) || field.options.some(option => option.value === value));
    case 'string': case 'text': case 'code':
      return typeof value === 'string' && (value !== '' || !field.required) && !value.startsWith('=');
    case 'json': case 'hidden':
      return isJson(value);
    default:
      // Registration admits no other type to a set (core's `parameterSets`).
      return false;
  }
}

/** Whether the number input the field renders (`step` of 10^-precision from `min`) takes the value. */
function onStep(value: number, base: number, precision: number | undefined): boolean {
  if (precision === undefined) return true;
  // 15 significant digits drop the binary noise of the subtraction (0.51 - 0.5) and nothing
  // a field could hold: 50000.005 at precision 2 stays 5000000.5 steps, off the step.
  return Number.isInteger(Number(((value - base) * 10 ** precision).toPrecision(15)));
}

function isJson(value: unknown, depth = 0): boolean {
  if (depth > 32) return false;
  if (typeof value === 'string') return !value.startsWith('=');
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(item => isJson(item, depth + 1));
  return isPlainObject(value) && Object.values(value).every(item => isJson(item, depth + 1));
}

interface SetContext {
  t: Translate;
  canRedraw(): boolean;
  changed(redraw: boolean): void;
}

/** The chooser of one parameter set: the host's entries, the one the node holds selected. */
export function renderParameterSet(parent: HTMLElement, set: ParameterSet, list: List, values: Record<string, ParamValue>, ctx: SetContext) {
  const { t } = ctx;
  const wrapper = document.createElement('div');
  wrapper.className = 'field parameter-set';
  wrapper.dataset.set = set.name;
  const label = document.createElement('label');
  const select = document.createElement('select');
  select.name = set.name;
  label.append(t(set.label), select);
  wrapper.append(label);
  const note = document.createElement('small');
  wrapper.append(note);
  parent.append(wrapper);
  if (list.state !== 'done') {
    select.add(new Option(t(list.state === 'loading' ? 'Loading…' : 'Could not load the list.'), ''));
    select.disabled = true;
    if (list.state === 'failed') note.textContent = t('Enter the values below instead.');
    return;
  }
  const same = (entry: ParameterSetEntry) =>
    set.parameters.every(name => JSON.stringify(values[name]) === JSON.stringify(entry.values[name]));
  const held = list.entries.findIndex(same);
  const empty = set.parameters.every(name => values[name] === undefined || values[name] === '');
  select.add(new Option(held < 0 && !empty ? t('Other values') : '—', ''));
  list.entries.forEach((entry, index) => {
    const option = new Option(entry.label, String(index), false, index === held);
    if (entry.description) option.title = entry.description;
    select.add(option);
  });
  const notes = [set.description ? t(set.description) : '',
    list.entries.length ? '' : t('The host lists no entries.'),
    list.ignored ? t('{n} entries could not be used.').replace('{n}', String(list.ignored)) : ''];
  note.textContent = notes.filter(Boolean).join(' ');
  select.onchange = () => {
    const entry = list.entries[Number(select.value)];
    if (select.value === '' || !entry || !ctx.canRedraw()) {
      select.value = held < 0 ? '' : String(held);
      return;
    }
    for (const name of set.parameters) values[name] = structuredClone(entry.values[name]);
    ctx.changed(true);
  };
}
