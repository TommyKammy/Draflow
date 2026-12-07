/**
 * The definitions the Rule Designer page starts with (R1c-07): a rule with two published
 * revisions and saved tests, a decision table with one, and a rule written for a later
 * version of the rules, which the designer can only show read-only (D-R1c-4).
 */

/** Ticket fields, as the host projects them from its records. */
const ticket = {
  id: 'ticket',
  revision: 2,
  fields: {
    priority: { type: 'string', required: true, nullable: false },
    amount: { type: 'number', required: true, nullable: false, integer: true },
    urgent: { type: 'boolean', required: false, nullable: true },
    region: { type: 'string', required: false, nullable: false },
  },
};

function escalation(revision: number, threshold: number) {
  return {
    schema: 'draflow.rule',
    schemaVersion: 1,
    id: 'escalation',
    revision,
    semanticsVersion: 'strict/1',
    title: 'Escalation',
    description: 'Tickets that go to a manager.',
    metadata: { owner: 'ops', tags: ['support', 'billing'] },
    inputSchema: ticket,
    outputSchema: { id: 'route', revision: 1, type: 'object', fields: { route: { type: 'string', required: true, nullable: false } } },
    when: {
      all: [
        { field: 'priority', op: 'eq', value: 'high' },
        { any: [{ field: 'amount', op: 'gte', value: threshold }, { field: 'urgent', op: 'eq', value: true }] },
      ],
    },
    then: { route: 'manager' },
  };
}

const routing = {
  schema: 'draflow.decisionTable',
  schemaVersion: 1,
  id: 'routing',
  revision: 4,
  semanticsVersion: 'strict/1',
  title: 'Routing',
  metadata: { owner: 'ops' },
  hitPolicy: 'first',
  inputSchema: ticket,
  outputSchema: {
    id: 'queue',
    revision: 1,
    type: 'object',
    fields: {
      queue: { type: 'string', required: true, nullable: false },
      level: { type: 'number', integer: true, required: true, nullable: false },
    },
  },
  rows: [
    { id: 'high', when: { field: 'priority', op: 'eq', value: 'high' }, then: { queue: 'urgent', level: 2 } },
    { id: 'big', when: { field: 'amount', op: 'gte', value: 1000 }, then: { queue: 'finance', level: 1 } },
  ],
  default: { then: { queue: 'general', level: 0 } },
};

/** Written by a later version: an unsupported schema version, operator and member. */
const legacy = {
  schema: 'draflow.rule',
  schemaVersion: 2,
  id: 'legacy-score',
  revision: 1,
  semanticsVersion: 'strict/2',
  title: 'Score',
  inputSchema: ticket,
  when: { field: 'amount', op: 'near', value: 500, tolerance: 50 },
  weights: { amount: 0.7, priority: 0.3 },
};

export interface Example {
  id: string;
  label: string;
  published: { definition: unknown; publishedBy: string; publishedAt: number }[];
  tests?: unknown;
}

export const examples: readonly Example[] = [
  {
    id: 'escalation',
    label: 'Escalation（規則）',
    published: [
      { definition: escalation(1, 500), publishedBy: 'kim', publishedAt: Date.UTC(2026, 10, 2, 1, 30) },
      { definition: escalation(2, 100), publishedBy: 'sato', publishedAt: Date.UTC(2026, 10, 20, 6, 0) },
    ],
    tests: {
      schema: 'draflow.ruleTests',
      schemaVersion: 1,
      target: { id: 'escalation' },
      cases: [
        { id: 'case-1', title: 'High and large', input: { priority: 'high', amount: 200 }, expect: { status: 'matched', output: { route: 'manager' } } },
        { id: 'case-2', title: 'Low', input: { priority: 'low', amount: 200 }, expect: { status: 'notMatched' } },
      ],
    },
  },
  {
    id: 'routing',
    label: 'Routing（決定表）',
    published: [{ definition: routing, publishedBy: 'kim', publishedAt: Date.UTC(2026, 10, 25, 2, 15) }],
  },
  {
    id: 'legacy-score',
    label: 'Score（新しい版で作成）',
    published: [{ definition: legacy, publishedBy: 'lee', publishedAt: Date.UTC(2026, 11, 1, 9, 0) }],
  },
];

/** Field labels the host passes for each locale; they are never written into a definition. */
export const fieldLabels = {
  en: {
    priority: { label: 'Priority' },
    amount: { label: 'Amount', description: 'In whole yen.' },
    urgent: { label: 'Urgent' },
    region: { label: 'Region' },
  },
  ja: {
    priority: { label: '優先度' },
    amount: { label: '金額', description: '円単位の整数' },
    urgent: { label: '至急' },
    region: { label: '地域' },
  },
} as const;
