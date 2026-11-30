import { describe, expect, it } from 'vitest';
import {
  ExecutionEngine,
  NodeRegistry,
  createConnection,
  createNode,
  createWorkflow,
  validateWorkflow,
  type Item,
  type NodeType,
  type ParamValue,
  type WorkflowNode,
} from '@draflow/core';
import type { ResolvedRuleDefinition } from '@draflow/rules';
import { createRuleEvaluateNode, RULE_EVALUATE_NODE_TYPE, type RuleReference, type RuleResolver } from '../src/index.js';

/** The due-date change rule from the extension proposal (6.3). */
function dueChangeRule(overrides: { id?: string; revision?: number; contentDigest?: string } = {}): ResolvedRuleDefinition {
  return {
    definition: {
      schema: 'draflow.rule',
      schemaVersion: 1,
      id: overrides.id ?? 'due-change.long-delay-route',
      revision: overrides.revision ?? 3,
      semanticsVersion: 'strict/1',
      inputSchema: {
        id: 'due-change.approval-facts',
        revision: 1,
        fields: {
          delayDays: { type: 'number', integer: true, required: true, nullable: false },
          urgent: { type: 'boolean', required: false, nullable: false },
        },
      },
      outputSchema: {
        id: 'due-change.approval-route',
        revision: 1,
        type: 'object',
        fields: { approvalRoute: { type: 'string', required: true, nullable: false } },
      },
      // `urgent` is optional: comparing a missing field is invalid in strict/1, so guard it.
      when: {
        any: [
          { field: 'delayDays', op: 'gte', value: 14 },
          { all: [{ field: 'urgent', op: 'hasField' }, { field: 'urgent', op: 'eq', value: true }] },
        ],
      },
      then: { approvalRoute: 'projectAdmin' },
    },
    contentDigest: overrides.contentDigest ?? 'sha256:due-change-3',
    dependencies: [],
  };
}

const pin = { ruleId: 'due-change.long-delay-route', revision: 3, contentDigest: 'sha256:due-change-3' };

/** Emits the items given in its `items` parameter. */
const sourceType: NodeType = {
  type: 'test.source',
  version: 1,
  meta: { label: 'Source', category: 'trigger' },
  ports: { inputs: [], outputs: [{ type: 'main' }] },
  parameters: [{ name: 'items', label: 'Items', type: 'json', literal: true, default: [] }],
  execute(ctx) {
    return ctx.param<Item[]>('items', 0);
  },
};

const sinkType: NodeType = {
  type: 'test.sink',
  version: 1,
  meta: { label: 'Sink', category: 'core' },
  ports: { inputs: [{ type: 'main', required: true }], outputs: [{ type: 'main' }] },
  parameters: [],
  execute(ctx) {
    return [...ctx.items];
  },
};

interface Setup {
  resolve?: RuleResolver;
  limits?: Parameters<typeof createRuleEvaluateNode>[0]['limits'];
  parameters?: Record<string, ParamValue>;
  settings?: WorkflowNode['settings'];
  items: Item[];
}

function setup({ resolve = () => dueChangeRule(), limits, parameters = {}, settings, items }: Setup) {
  const calls: RuleReference[] = [];
  const node = createRuleEvaluateNode({
    resolve: (reference, signal) => {
      calls.push(reference);
      return resolve(reference, signal);
    },
    ...(limits === undefined ? {} : { limits }),
  });
  const registry = new NodeRegistry().registerAll([sourceType, sinkType, node]);
  const errorOutput = settings?.onError === 'errorOutput';
  const workflow = createWorkflow({
    nodes: [
      createNode({ id: 'source', type: sourceType.type, name: 'Source', parameters: { items: items as unknown as ParamValue } }),
      createNode({
        id: 'rule',
        type: RULE_EVALUATE_NODE_TYPE,
        name: 'Route',
        parameters: { ...pin, ...parameters },
        ...(settings === undefined ? {} : { settings }),
      }),
      createNode({ id: 'matched', type: sinkType.type, name: 'Matched' }),
      createNode({ id: 'notMatched', type: sinkType.type, name: 'Not matched' }),
      createNode({ id: 'failed', type: sinkType.type, name: 'Failed' }),
    ],
    connections: [
      createConnection({ node: 'source', port: 'main', index: 0 }, { node: 'rule', port: 'main', index: 0 }),
      createConnection({ node: 'rule', port: 'main', index: 0 }, { node: 'matched', port: 'main', index: 0 }),
      createConnection({ node: 'rule', port: 'main', index: 1 }, { node: 'notMatched', port: 'main', index: 0 }),
      ...(errorOutput
        ? [createConnection({ node: 'rule', port: 'error', index: 0 }, { node: 'failed', port: 'main', index: 0 })]
        : []),
    ],
  });
  const run = () => new ExecutionEngine({ registry }).run(workflow).done;
  const routed = async () => {
    const result = await run();
    const items = (id: string) => (result.runData[id]?.[0]?.output?.main?.[0] ?? []).map((item) => item.json);
    return { result, matched: items('matched'), notMatched: items('notMatched'), failed: items('failed') };
  };
  return { calls, registry, workflow, run, routed };
}

const items = (...rows: Record<string, unknown>[]): Item[] => rows.map((json) => ({ json: json as Item['json'] }));

describe('Rule Evaluate node', () => {
  it('routes matched and unmatched items with the result, evidence and a value-free trace', async () => {
    const { routed, calls } = setup({ items: items({ delayDays: 21, task: 'T-1' }, { delayDays: 3, task: 'T-2' }) });
    const { result, matched, notMatched } = await routed();

    expect(result.status).toBe('success');
    expect(matched).toEqual([
      {
        delayDays: 21,
        task: 'T-1',
        rule: {
          status: 'matched',
          output: { approvalRoute: 'projectAdmin' },
          evidence: {
            definition: { id: pin.ruleId, revision: 3, contentDigest: pin.contentDigest },
            semanticsVersion: 'strict/1',
            inputSchema: { id: 'due-change.approval-facts', revision: 1 },
            outputSchema: { id: 'due-change.approval-route', revision: 1 },
            dependencies: [],
          },
          trace: {
            conditions: [
              { path: '/when', op: 'any', result: 'true' },
              { path: '/when/any/0', op: 'gte', field: 'delayDays', result: 'true' },
              { path: '/when/any/1', op: 'all', result: 'skipped' },
              { path: '/when/any/1/all/0', op: 'hasField', field: 'urgent', result: 'skipped' },
              { path: '/when/any/1/all/1', op: 'eq', field: 'urgent', result: 'skipped' },
            ],
          },
        },
      },
    ]);
    expect(notMatched).toHaveLength(1);
    expect(notMatched[0]).toMatchObject({ task: 'T-2', rule: { status: 'notMatched' } });
    expect(notMatched[0]?.rule).not.toHaveProperty('output');
    // The trace carries no input values.
    const conditions = (notMatched[0]?.rule as { trace: { conditions: object[] } }).trace.conditions;
    expect(conditions.length).toBe(5);
    expect(conditions.filter((entry) => 'value' in entry)).toEqual([]);
    // Resolved once per run, by id and revision only.
    expect(calls).toEqual([{ id: pin.ruleId, revision: 3 }]);
  });

  it('keeps binary data and pairs each output with its input item', async () => {
    const binary = { file: { mimeType: 'text/plain', id: 'b1' } };
    const { run } = setup({ items: [{ json: { delayDays: 3 } }, { json: { delayDays: 30 }, binary } as Item] });
    const result = await run();
    const output = result.runData.rule?.[0]?.output?.main;
    expect(output?.[0]?.[0]).toMatchObject({ binary, pairedItem: { item: 1 } });
    expect(output?.[1]?.[0]).toMatchObject({ pairedItem: { item: 0 } });
  });

  it('projects declared fields: mapped values first, then the item property of the same ID', async () => {
    const { routed } = setup({
      parameters: { inputs: { delayDays: '={{ $json.days }}' } },
      // `days` is mapped; `urgent` is read by name; `note` is not declared and is not read.
      items: items({ days: 2, urgent: true, note: { anything: [1, 2] } }, { days: 2 }),
    });
    const { result, matched, notMatched } = await routed();
    expect(result.status).toBe('success');
    expect(matched.map((json) => json.rule && (json.rule as { trace: unknown }).trace)).toEqual([
      {
        conditions: [
          { path: '/when', op: 'any', result: 'true' },
          { path: '/when/any/0', op: 'gte', field: 'delayDays', result: 'false' },
          { path: '/when/any/1', op: 'all', result: 'true' },
          { path: '/when/any/1/all/0', op: 'hasField', field: 'urgent', result: 'true' },
          { path: '/when/any/1/all/1', op: 'eq', field: 'urgent', result: 'true' },
        ],
      },
    ]);
    expect(notMatched).toHaveLength(1);
  });

  it('writes the result to the chosen field, and omits the trace when asked', async () => {
    const { routed } = setup({ parameters: { resultField: 'route', trace: 'none' }, items: items({ delayDays: 14 }) });
    const { matched } = await routed();
    expect(matched[0]).toHaveProperty('route.status', 'matched');
    expect(matched[0]).not.toHaveProperty('rule');
    expect(matched[0]?.route).not.toHaveProperty('trace');
  });

  describe('fails, routing nothing, when', () => {
    async function failure(options: Setup) {
      const { result, matched, notMatched } = await setup(options).routed();
      expect(result.status).toBe('error');
      expect([...matched, ...notMatched]).toEqual([]);
      return result.error?.message ?? '';
    }

    it('the host does not have the pinned revision', async () => {
      expect(await failure({ resolve: () => undefined, items: items({ delayDays: 21 }) })).toBe(
        'rule_not_found: Rule "due-change.long-delay-route" revision 3 is not available',
      );
    });

    it('the host returns another rule, revision or content', async () => {
      for (const other of [{ id: 'other.rule' }, { revision: 4 }, { contentDigest: 'sha256:changed' }]) {
        const message = await failure({ resolve: () => dueChangeRule(other), items: items({ delayDays: 21 }) });
        expect(message).toMatch(/^rule_reference_mismatch: /);
      }
    });

    it('the host returns an invalid definition, judged by the host limits', async () => {
      const broken = dueChangeRule();
      (broken.definition as { when: unknown }).when = { all: [] };
      expect(await failure({ resolve: () => broken, items: items({ delayDays: 21 }) })).toMatch(
        /^rule_definition_invalid: .*invalid_definition\/empty_group at \/when/,
      );
      // Valid by default, but over a stricter host limit.
      expect(await failure({ limits: { maxConditions: 2 }, items: items({ delayDays: 21 }) })).toMatch(
        /^rule_definition_invalid: .*too_many_conditions/,
      );
    });

    it('the resolver throws', async () => {
      expect(
        await failure({
          resolve: async () => {
            throw new Error('ledger unavailable');
          },
          items: items({ delayDays: 21 }),
        }),
      ).toBe('ledger unavailable');
    });

    it('an input is mapped to a field the rule does not declare', async () => {
      expect(await failure({ parameters: { inputs: { delay: 3 } }, items: items({ delayDays: 21 }) })).toBe(
        'unknown_input_mapping: Input "delay" is not a field of Rule "due-change.long-delay-route" revision 3',
      );
    });

    it('any item is invalid, without putting its values in the message', async () => {
      const message = await failure({ items: items({ delayDays: 30 }, { delayDays: 'SECRET-14' }) });
      expect(message).toBe(
        'rule_input_invalid: Rule "due-change.long-delay-route" revision 3 is invalid for item 1: invalid_input/type_mismatch (field delayDays)',
      );
      expect(message).not.toContain('SECRET');
      // A field mapped to `undefined` is missing, and this one is required.
      expect(await failure({ parameters: { inputs: { delayDays: '={{ $json.none }}' } }, items: items({ delayDays: 30 }) })).toMatch(
        /invalid_input\/missing_required \(field delayDays\)/,
      );
    });

    it('a node parameter is unusable', async () => {
      expect(await failure({ parameters: { resultField: '__proto__' }, items: items({ delayDays: 1 }) })).toMatch(
        /^invalid_node_parameter: /,
      );
      expect(await failure({ parameters: { revision: 0 }, items: items({ delayDays: 1 }) })).toMatch(/^invalid_rule_reference: /);
    });
  });

  it('sends a failure to the error output, never to Matched', async () => {
    const { routed } = setup({ settings: { onError: 'errorOutput' }, resolve: () => undefined, items: items({ delayDays: 21 }) });
    const { result, matched, notMatched, failed } = await routed();
    expect(result.status).toBe('success');
    expect([...matched, ...notMatched]).toEqual([]);
    expect(failed).toEqual([{ error: 'rule_not_found: Rule "due-change.long-delay-route" revision 3 is not available' }]);
  });

  it('cannot be configured to continue on error or to pin by expression', () => {
    const continuing = setup({ settings: { onError: 'continue' }, items: [] });
    expect(validateWorkflow(continuing.workflow, continuing.registry).issues.map((issue) => issue.code)).toEqual([
      'ON_ERROR_UNSUPPORTED',
    ]);
    const dynamic = setup({ parameters: { ruleId: '={{ $json.rule }}', revision: 3 }, items: [] });
    expect(validateWorkflow(dynamic.workflow, dynamic.registry).issues.map((issue) => [issue.code, issue.path])).toEqual([
      ['LITERAL_PARAMETER_EXPRESSION', 'parameters.ruleId'],
    ]);
  });

  it('declares no external effect and two outputs', () => {
    const node = createRuleEvaluateNode({ resolve: () => undefined });
    expect(node.meta.externalEffect).toBe('none');
    expect(node.ports.outputs.map((port) => port.label)).toEqual(['Matched', 'Not matched']);
    expect(node.errorModes).toEqual(['errorOutput']);
  });
});
