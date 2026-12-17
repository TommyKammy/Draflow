import { parseHostCommandWaitRequest } from '@draflow/host-command';
import { DEFAULT_RULE_LIMITS, type Scalar } from '@draflow/rules';
import {
  matchesType, MAX_EPOCH_MS, wellFormed, type AutomationCatalog, type AutomationEvent, type AutomationField, type WorkflowRef,
} from './types.js';

export interface AutomationIssue {
  /** JSON Pointer into the candidate, including for absent properties. */
  path: string;
  reason: 'required' | 'invalid_type' | 'invalid_value' | 'unknown_property' | 'unknown_event'
    | 'unknown_operation' | 'unknown_field' | 'unknown_argument' | 'unknown_rule' | 'unknown_workflow'
    | 'invalid_rule' | 'incompatible_rule_input' | 'optional_field' | 'choice_mismatch' | 'invalid_binding' | 'command_too_large';
}

export interface AutomationCheck {
  ok: boolean;
  issues: AutomationIssue[];
}

type Data = Record<string, unknown>;
const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && wellFormed(v);
const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
const escape = (key: string) => key.replaceAll('~', '~0').replaceAll('/', '~1');

/** Walk only the fixed document shape. Never evaluate expressions, invoke getters or resolve "latest". */
export function checkAutomation(
  catalog: AutomationCatalog,
  choices: ReadonlyMap<AutomationField, ReadonlySet<Scalar>>,
  candidate: unknown,
): AutomationCheck {
  const issues: AutomationIssue[] = [];
  function fail(path: string, reason: AutomationIssue['reason']) {
    issues.push({ path, reason });
  }

  function object(value: unknown, path: string, keys?: string[]): Data | undefined {
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || ![null, Object.prototype].includes(Object.getPrototypeOf(value))) {
      fail(path, value === undefined ? 'required' : 'invalid_type');
      return;
    }
    const data: Data = Object.create(null);
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') {
        fail(path, 'unknown_property');
        continue;
      }
      const at = path + '/' + escape(key);
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (keys && !keys.includes(key)) fail(at, 'unknown_property');
      else if (!descriptor.enumerable || !('value' in descriptor) || descriptor.value === undefined)
        fail(at, 'invalid_type');
      else data[key] = descriptor.value;
    }
    return data;
  }

  function eventFor(id: unknown, path: string) {
    const event = catalog.events.find(entry => entry.id === id);
    if (!event) fail(path, id === undefined ? 'required' : 'unknown_event');
    else if (event.fields.some(f => f.required && f.choices?.length === 0)) fail(path, 'choice_mismatch');
    return event;
  }

  function pin(value: unknown, path: string, pins: readonly WorkflowRef[] | undefined, rule: boolean) {
    if (value === undefined) return;
    const ref = object(value, path, rule ? ['id', 'revision', 'contentDigest'] : ['id', 'revision']);
    if (!ref) return;
    if (!text(ref.id)) fail(path + '/id', 'invalid_value');
    if (!positive(ref.revision)) fail(path + '/revision', 'invalid_value');
    if (rule && !text(ref.contentDigest)) fail(path + '/contentDigest', 'invalid_value');
    const found = pins?.find(p => p.id === ref.id && p.revision === ref.revision);
    if (!found || (rule && (!('contentDigest' in found) || found.contentDigest !== ref.contentDigest)))
      fail(path, rule ? 'unknown_rule' : 'unknown_workflow');
  }

  function fieldFor(event: AutomationEvent | undefined, id: unknown, path: string, required: boolean) {
    const field = event?.fields.find(f => f.id === id);
    if (!field) fail(path, id === undefined ? 'required' : 'unknown_field');
    else if (required && !field.required) fail(path, 'optional_field');
    return field;
  }

  function waitKey(event: AutomationEvent | undefined, id: unknown, path: string) {
    const field = fieldFor(event, id, path, true);
    if (!field) return;
    if (field.type !== 'string') fail(path, 'invalid_type');
    else if (field.choices && !field.choices.some(c => text(c.value))) fail(path, 'choice_mismatch');
    else return field;
  }

  const doc = object(candidate, '', [
    'schema', 'schemaVersion', 'id', 'revision', 'event', 'condition', 'wait', 'operation', 'arguments', 'workflow',
  ]);
  if (!doc) return { ok: false, issues };
  if (doc.schema !== 'draflow.automation') fail('/schema', 'invalid_value');
  if (doc.schemaVersion !== 1) fail('/schemaVersion', 'invalid_value');
  if (!text(doc.id) || doc.id.length > DEFAULT_RULE_LIMITS.maxStringLength) fail('/id', 'invalid_value');
  if (!positive(doc.revision)) fail('/revision', 'invalid_value');

  const event = eventFor(doc.event, '/event');
  pin(doc.condition, '/condition', event?.rules, true);
  if (doc.wait !== undefined) {
    const wait = object(doc.wait, '/wait', ['afterMs', 'key', 'cancel', 'recheck']);
    if (wait) {
      if (!positive(wait.afterMs) || wait.afterMs > MAX_EPOCH_MS) fail('/wait/afterMs', 'invalid_value');
      const subject = waitKey(event, wait.key, '/wait/key');
      pin(wait.recheck, '/wait/recheck', event?.rules, true);
      if (wait.cancel !== undefined) {
        const cancel = object(wait.cancel, '/wait/cancel', ['event', 'key', 'condition']);
        if (cancel) {
          const other = eventFor(cancel.event, '/wait/cancel/event');
          const cancellation = waitKey(other, cancel.key, '/wait/cancel/key');
          const allowedKeys = cancellation && choices.get(cancellation);
          if (subject?.choices && allowedKeys && !subject.choices.some(c => text(c.value) && allowedKeys.has(c.value)))
            fail('/wait/cancel/key', 'choice_mismatch');
          pin(cancel.condition, '/wait/cancel/condition', other?.rules, true);
        }
      }
    }
  }

  const operation = catalog.operations.find(entry => entry.id === doc.operation);
  if (!operation) fail('/operation', doc.operation === undefined ? 'required' : 'unknown_operation');
  pin(doc.workflow, '/workflow', operation?.workflows, false);
  const args = object(doc.arguments, '/arguments');
  if (args && operation) {
    const minimum: Record<string, Scalar> = {};
    const allowed = new Map(operation.arguments.map(arg => [arg.id, arg]));
    for (const arg of operation.arguments) {
      if (arg.required && !Object.hasOwn(args, arg.id)) fail('/arguments/' + arg.id, 'required');
    }
    for (const [id, raw] of Object.entries(args)) {
      const path = '/arguments/' + escape(id);
      const target = allowed.get(id);
      if (!target) {
        fail(path, 'unknown_argument');
        continue;
      }
      const binding = object(raw, path, ['value', 'field']);
      if (!binding) continue;
      const values = choices.get(target);
      if (Object.hasOwn(binding, 'field') === Object.hasOwn(binding, 'value')) {
        fail(path, 'invalid_binding');
      } else if ('value' in binding) {
        if (typeof binding.value === 'string' && !wellFormed(binding.value)) fail(path + '/value', 'invalid_value');
        else if (!matchesType(binding.value, target.type)) fail(path + '/value', 'invalid_type');
        else if (values && !values.has(binding.value)) fail(path + '/value', 'choice_mismatch');
        else minimum[id] = binding.value;
      } else {
        const field = fieldFor(event, binding.field, path + '/field', target.required);
        if (field && field.type !== target.type) fail(path + '/field', 'invalid_type');
        else if (field && !compatibleChoices(field, values)) fail(path + '/field', 'choice_mismatch');
        else if (field?.required) minimum[id] = field.type === 'string' ? '' : field.type === 'boolean' ? true : 0;
      }
    }
    // Include mandatory keys even when their actual values are known only at delivery.
    if (!parseHostCommandWaitRequest({ type: operation.id, step: 'check', operationId: 'check', input: minimum }).ok)
      fail('/arguments', 'command_too_large');
  }
  return { ok: issues.length === 0, issues };
}

function compatibleChoices(source: AutomationField, allowed: ReadonlySet<Scalar> | undefined): boolean {
  if (source.choices?.length === 0) return false;
  if (!allowed) return true;
  if (source.choices) return source.choices.every(c => allowed.has(c.value));
  // Booleans have a finite domain even without explicit display labels.
  return source.type === 'boolean' && allowed.has(true) && allowed.has(false);
}

/** The field picker follows the same optionality, scalar and choice rules as publication. */
export function compatibleFields(fields: readonly AutomationField[], argument: AutomationField): AutomationField[] {
  const allowed = argument.choices && new Set(argument.choices.map(c => c.value));
  return fields.filter(field => (!argument.required || field.required) && field.type === argument.type
    && compatibleChoices(field, allowed));
}
