import type { ResolvedRuleDefinition } from '@draflow/rules';

// The demo host supplies exact revisions for trials and publication checks.
export const pending = { id: 'pending', revision: 2, contentDigest: 'sha256:demo-pending' };
export const answered = { id: 'answered', revision: 1, contentDigest: 'sha256:demo-answered' };
const record = { type: 'string', required: true, nullable: false } as const;

export const rules: ResolvedRuleDefinition[] = [
  {
    contentDigest: pending.contentDigest, dependencies: [],
    definition: {
      schema: 'draflow.rule', schemaVersion: 1, id: pending.id, revision: pending.revision, semanticsVersion: 'strict/1',
      inputSchema: { id: 'entry', revision: 1, fields: {
        record, pending: { type: 'boolean', required: true, nullable: false },
        owner: { type: 'string', required: false, nullable: false },
        count: { type: 'number', required: false, nullable: false },
        memo: { type: 'string', required: false, nullable: false },
      } },
      when: { field: 'pending', op: 'eq', value: true },
    },
  },
  {
    contentDigest: answered.contentDigest, dependencies: [],
    definition: {
      schema: 'draflow.rule', schemaVersion: 1, id: answered.id, revision: answered.revision, semanticsVersion: 'strict/1',
      inputSchema: { id: 'reply', revision: 1, fields: { record } },
      when: { field: 'record', op: 'neq', value: '' },
    },
  },
];

export const earlier = { id: 'pending', revision: 1, contentDigest: 'sha256:demo-pending-v1' };
const original = structuredClone(rules[0]!);
original.definition.revision = earlier.revision;
original.contentDigest = earlier.contentDigest;
rules.push(original);

// The changed-field policy has its own pin. Existing publications keep the string schema.
export const numericOwner = { id: 'pending', revision: 3, contentDigest: 'sha256:demo-pending-v3' };
const numeric = structuredClone(rules[0]!);
numeric.definition.revision = numericOwner.revision;
numeric.definition.inputSchema.revision = 2;
numeric.definition.inputSchema.fields.owner = { type: 'number', required: false, nullable: false };
numeric.contentDigest = numericOwner.contentDigest;
rules.push(numeric);

// Share the host's typed example between the trial dialog and the saved publication case.
export function sampleFields(event: string, policy: string) {
  const fields: Record<string, string | boolean | number> = { record: 'R-14' };
  if (event !== 'reply') fields.pending = true;
  if (event === 'entered') Object.assign(fields, { owner: policy === 'changed' ? 8 : 'user-8', count: 1 });
  return fields;
}
