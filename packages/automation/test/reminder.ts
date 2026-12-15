import type { AutomationOccurrence, AutomationSource } from '../src/index.js';

export function reminder(): AutomationSource {
  const record = { id: 'record', label: 'Record', type: 'string', required: true } as const;
  const pending = { id: 'pending', label: 'Pending', type: 'boolean', required: true } as const;
  const rule = { id: 'pending', revision: 1, contentDigest: 'sha256:fixture' };
  return {
    catalog: {
      events: [
        { id: 'entered', label: 'Entered', fields: [record, pending], rules: [rule] },
        { id: 'reply', label: 'Reply', fields: [record, pending], rules: [rule] },
      ],
      operations: [{ id: 'notify', label: 'Notify', arguments: [record, pending] }],
    },
    definition: {
      id: 'remind', revision: 7, schema: 'draflow.automation', schemaVersion: 1, event: 'entered', condition: rule,
      wait: { key: 'record', afterMs: 3600000, cancel: { event: 'reply', key: 'record' }, recheck: rule },
      operation: 'notify', arguments: { record: { field: 'record' }, pending: { value: false } },
    },
    rules: [{
      contentDigest: rule.contentDigest, dependencies: [],
      definition: {
        schema: 'draflow.rule', schemaVersion: 1, semanticsVersion: 'strict/1', id: rule.id, revision: 1,
        inputSchema: { id: 'state', revision: 1, fields: {
          record: { type: 'string', required: true, nullable: false },
          pending: { type: 'boolean', required: true, nullable: false },
        } },
        when: { op: 'eq', field: 'pending', value: true },
      },
    }],
  };
}

export const entry: AutomationOccurrence = {
  organization: 'org', project: 'project', eventId: 'first', parentRunId: null,
  occurredAt: 0, event: 'entered', fields: { record: 'a', pending: true },
};
