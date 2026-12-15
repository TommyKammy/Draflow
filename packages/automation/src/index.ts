import { isHostCommandId } from '@draflow/host-command';
import type { Scalar } from '@draflow/rules';
import { checkAutomation, type AutomationCheck } from './validation.js';
import { matchesType, type AutomationCatalog, type AutomationField, type Named, type WorkflowRef } from './types.js';

export type {
  ArgumentBinding, AutomationCatalog, AutomationDefinition, AutomationEvent, AutomationField, AutomationOperation, WorkflowRef,
} from './types.js';
export type { AutomationCheck, AutomationIssue } from './validation.js';
export { compatibleFields } from './validation.js';

function checkNames(entries: readonly Named[], group: string) {
  const ids = new Set<string>();
  for (const { id, label } of entries) {
    if (!isHostCommandId(id) || !id.trim() || !label.trim() || ids.has(id))
      throw new TypeError(`Invalid or duplicate ${group}: ${id}`);
    ids.add(id);
  }
}

function checkFields(fields: readonly AutomationField[], owner: string, index: Map<AutomationField, Set<Scalar>>) {
  checkNames(fields, owner);
  for (const field of fields) {
    const { id, type, required, choices } = field;
    // Keep field IDs compatible with Rules strict/1.
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(id) || ['__proto__', 'prototype', 'constructor'].includes(id)
      || !['string', 'number', 'boolean'].includes(type) || typeof required !== 'boolean')
      throw new TypeError(`Invalid field ${owner}.${id}`);
    if (choices === undefined) continue;
    const seen = new Set<Scalar>();
    for (const { label, value } of choices) {
      if (!label.trim() || !matchesType(value, type) || seen.has(value))
        throw new TypeError(`Invalid or duplicate choice for ${owner}.${id}`);
      seen.add(value);
    }
    index.set(field, seen);
  }
}

function checkPins(pins: readonly WorkflowRef[]) {
  const seen = new Set<string>();
  for (const { id, revision } of pins) {
    const key = JSON.stringify([id, revision]);
    if (!id.trim() || !Number.isSafeInteger(revision) || revision < 1 || seen.has(key))
      throw new TypeError(`Invalid or duplicate revision ${key}`);
    seen.add(key);
  }
}

/** Register trusted host metadata. Each registration captures a new, independent permission set. */
export function createAutomationCatalog(input: AutomationCatalog): AutomationCatalog & {
  check: (candidate: unknown) => AutomationCheck;
} {
  const { events, operations } = structuredClone({ events: input.events, operations: input.operations });
  checkNames(events, 'event');
  checkNames(operations, 'operation');
  const choices = new Map<AutomationField, Set<Scalar>>();
  for (const event of events) {
    checkFields(event.fields, event.id, choices);
    checkPins(event.rules ?? []);
    for (const rule of event.rules ?? []) {
      // DOCUMENT_ID in @draflow/rules applies to rules, not workflow IDs.
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(rule.id)) throw new TypeError(`Invalid Rule ID: ${rule.id}`);
      if (!rule.contentDigest.trim()) throw new TypeError(`Missing digest for ${rule.id}`);
    }
  }
  for (const operation of operations) {
    checkFields(operation.arguments, operation.id, choices);
    checkPins(operation.workflows ?? []);
  }
  const catalog = { events, operations };
  return { ...structuredClone(catalog), check: candidate => checkAutomation(catalog, choices, candidate) };
}

export { planAutomationRun } from './causality.js';
export type { AutomationCause, AutomationParent, AutomationPlan, AutomationTrace } from './causality.js';
