import { describe, expect, it } from 'vitest';
import {
  ExecutionEngine,
  NodeRegistry,
  inspectDeterminism,
  validateWorkflow,
  createConnection,
  createNode,
  createWorkflow,
  MAX_TASK_HINTS,
  type Connection,
  type NodeType,
  type Workflow,
  type WorkflowNode,
} from '@draflow/core';
import { snapshot, standardNodes } from '../src/index.js';

const registry = new NodeRegistry().registerAll(standardNodes);

function node(
  id: string,
  type: string,
  name: string,
  x: number,
  parameters: Record<string, unknown> = {},
): WorkflowNode {
  return createNode({
    id,
    type,
    name,
    position: { x, y: 0 },
    parameters: parameters as WorkflowNode['parameters'],
  });
}

function connect(
  from: string,
  to: string,
  fromPort = 'main',
  fromIndex = 0,
  toIndex = 0,
): Connection {
  return createConnection(
    { node: from, port: fromPort, index: fromIndex },
    { node: to, port: 'main', index: toIndex },
  );
}

function workflow(nodes: WorkflowNode[], connections: Connection[]): Workflow {
  return createWorkflow({ nodes, connections });
}

function seed(...items: unknown[]) {
  return {
    triggerData: {
      main: [items.map((json) => ({ json: json as Record<string, never> }))],
    },
  };
}

async function run(
  wf: Workflow,
  options: Parameters<ExecutionEngine['run']>[1] = {},
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>,
) {
  const engine = new ExecutionEngine({
    registry,
    ...(fetchImpl === undefined ? {} : { fetch: fetchImpl }),
  });
  return engine.run(wf, options).done;
}

describe('standard nodes', () => {
  it('routes by first match, skips empty cases and keeps the fallback at main[3]', async () => {
    const route = node('s', 'draflow.switch', 'Switch', 0, {
      case1: { combinator: 'and', conditions: [
        { left: '={{ $json.score }}', operator: 'gte', right: '10' },
        { left: '={{ $json.active }}', operator: 'isTrue' },
      ] },
      case3: { combinator: 'or', conditions: [
        { left: '={{ $json.score }}', operator: 'gt', right: '3' },
        { left: '={{ $json.other }}', operator: 'exists' },
      ] },
    });
    const result = await run(workflow([route], []), seed(
      { score: 12, active: true }, { score: 10 }, { score: 2 }, { other: false }, {},
    ));
    expect(result.status).toBe('success');
    const task = result.runData.s![0]!;
    expect(task.output!.main!.map(items => items!.map(i => i.pairedItem))).toEqual([
      [{ item: 0, input: 0 }], [], [{ item: 1, input: 0 }, { item: 3, input: 0 }],
      [{ item: 2, input: 0 }, { item: 4, input: 0 }],
    ]);
    expect(task.hints?.map(h => h.data)).toEqual(['Case 1', 'Case 3', 'Fallback', 'Case 3', 'Fallback'].map(branch => ({ branch })));
  });

  it('does not evaluate later cases after a match, even beyond the hint limit', async () => {
    const route = node('s', 'draflow.switch', 'Switch', 0, {
      case1: { conditions: [{ left: '={{ $json.ok }}', operator: 'isTrue' }] },
      case2: { conditions: [{ left: '={{ $("Missing").item.json }}', operator: 'exists' }] },
    });
    const rows = Array.from({ length: MAX_TASK_HINTS + 2 }, () => ({ ok: true }));
    const result = await run(workflow([route], []), seed(...rows));
    expect(result.runData.s![0]!.output?.main?.[0]).toHaveLength(rows.length);
    expect(result.runData.s![0]!.hints).toHaveLength(MAX_TASK_HINTS);
  });

  it('keeps source lineage across Sort, Remove Duplicates, Limit and a Switch branch', async () => {
    const nodes = [
      node('t', 'draflow.manualTrigger', 'Source', 0),
      node('sort', 'draflow.sort', 'Sort', 1, {
        fields: [{ field: "prices[0]['unit cost']", direction: 'desc' }, { field: 'user.id' }],
      }),
      node('unique', 'draflow.removeDuplicates', 'Unique', 2, { fields: [{ field: 'user.id' }] }),
      node('limit', 'draflow.limit', 'Limit', 3, { count: 2, keep: 'last' }),
      node('s', 'draflow.switch', 'Switch', 4, {
        case2: { conditions: [{ left: '={{ $json.user.id }}', operator: 'equals', right: 'b' }] },
      }),
      node('out', 'draflow.set', 'Result', 5, { assignments: [{ name: 'origin', value: '={{ $("Source").item.json.index }}' }] }),
    ];
    const edges = nodes.slice(1).map((n, i) => connect(nodes[i]!.id, n.id, 'main', n.id === 'out' ? 1 : 0));
    const row = (index: number, id: string, price: number | null) =>
      ({ index, user: { id }, prices: [{ 'unit cost': price }] });
    const result = await run(workflow(nodes, edges), seed(
      row(0, 'b', 2), row(1, 'c', null), row(2, 'b', 10), row(3, 'a', 10), row(4, 'b', 10),
    ));
    expect(result.status).toBe('success');
    const output = (id: string) => result.runData[id]![0]!.output!.main![0]!.map(i => i.json);
    expect(output('sort').map(i => i.index)).toEqual([3, 2, 4, 0, 1]);
    expect(output('unique').map(i => i.index)).toEqual([3, 2, 1]);
    expect(output('limit').map(i => i.index)).toEqual([2, 1]);
    expect(output('out').map(i => i.origin)).toEqual([2]);
  });

  it('sorts scalar types deterministically and puts null and missing values last', async () => {
    const sort = node('s', 'draflow.sort', 'Sort', 0, { fields: [{ field: 'key' }] });
    const result = await run(workflow([sort], []), seed(
      { key: '2' }, { key: null }, { key: 10 }, { key: false }, {}, { key: '10' }, { key: 2 },
    ));
    expect(result.runData.s![0]!.output!.main![0]!.map(i => i.json.key)).toEqual([false, 2, 10, '10', '2', null, undefined]);
  });

  it('deduplicates nested JSON by content, not property insertion order, within one input only', async () => {
    const unique = node('n', 'draflow.removeDuplicates', 'Unique', 0);
    const input = seed({ data: { a: 1, b: [2, 3] } }, { data: { b: [2, 3], a: 1 } },
      { data: { a: '1', b: [2, 3] } }, { data: { b: [3, 2], a: 1 } });
    const engine = new ExecutionEngine({ registry });
    for (let i = 0; i < 2; i++) {
      const result = await engine.run(workflow([unique], []), input).done;
      expect(result.runData.n![0]!.output!.main![0]!.map(item => item.pairedItem))
        .toEqual([0, 2, 3].map(item => ({ item, input: 0 })));
    }
  });

  it('compares typed composite keys, retaining the first item and its binary data', async () => {
    const unique = node('n', 'draflow.removeDuplicates', 'Unique', 0, { fields: [{ field: 'a' }, { field: 'b' }] });
    const binary = { file: { id: 'first', mimeType: 'text/plain', size: 10 } };
    const result = await run(workflow([unique], []), { triggerData: { main: [[
      { json: { a: 1, b: null }, binary }, { json: { a: 1, b: null, other: true } },
      { json: { a: '1', b: null } }, { json: { a: 1, b: 'null' } },
    ]] } });
    const output = result.runData.n![0]!.output!.main![0]!;
    expect(output).toHaveLength(3);
    expect(output[0]?.binary).toEqual(binary);
  });

  it.each([
    ['first', 0, []], ['last', 0, []], ['first', 1, [1]], ['last', 1, [2]], ['last', 10, [1, 2]],
  ] as const)('limits %s to %i rows', async (keep, count, expected) => {
    const limit = node('n', 'draflow.limit', 'Limit', 0, { count: '={{ $json.n }}', keep });
    const result = await run(workflow([limit], []), seed({ id: 1, n: count }, { id: 2 }));
    expect(result.runData.n![0]!.output!.main![0]!.map(i => i.json.id)).toEqual(expected);
  });

  it.each([
    ['limit', { count: -1 }], ['limit', { count: 1.2 }], ['limit', { count: '={{ $json.missing }}' }],
    ['sort', { fields: [] }], ['sort', { fields: [{ field: 'a', direction: 'bad' }] }],
    ['sort', { fields: [{ field: 'a' }] }], ['sort', { fields: [{ field: 'a.fn()' }] }],
    ['removeDuplicates', { fields: [{ field: 'x' }] }], ['removeDuplicates', { fields: [{ field: 'constructor' }] }],
    ['switch', { case1: { conditions: [{ operator: 'unknown' }] } }],
  ] as [string, Record<string, unknown>][])('rejects invalid %s configuration %j', async (type, params) => {
    const result = await run(workflow([node('n', 'draflow.' + type, 'Test', 0, params)], []), seed({ a: {} }));
    expect(result.status).toBe('error');
    expect(result.failedNodeId).toBe('n');
  });

  it.each([0, 1, 2])('preserves the filtered source across %i NoOp nodes', async (count) => {
    const source = node('source', 'draflow.manualTrigger', 'Source', 0);
    const filter = node('filter', 'draflow.filter', 'Filter', 1, {
      conditions: { conditions: [{ left: '={{ $json.id }}', operator: 'equals', right: 'c' }] },
    });
    const passes = Array.from({ length: count }, (_, i) => node('p' + i, 'draflow.noOp', 'Pass ' + i, i + 2));
    const set = node('set', 'draflow.set', 'Set', count + 2, {
      assignments: [{ name: 'origin', value: '={{ $("Source").item.json.id }}' }],
    });
    const nodes = [source, filter, ...passes, set];
    const edges = nodes.slice(1).map((target, i) => connect(nodes[i]!.id, target.id));
    const result = await run(workflow(nodes, edges), seed({ id: 'a' }, { id: 'b' }, { id: 'c' }));
    expect(result.status).toBe('success');
    expect(result.runData.set?.[0]?.output?.main?.[0]?.map(item => item.json))
      .toEqual([{ id: 'c', origin: 'c' }]);
  });

  // R-06: the legacy If and Filter semantics are kept (null, loose booleans, empty conditions).
  it.each(['filter', 'if'])('compares resolved null values in %s', async (type) => {
    const wf = workflow([
      node('s', 'draflow.manualTrigger', 'Source', 0),
      node('n', 'draflow.' + type, 'Compare', 1, {
        conditions: { conditions: [{ left: '={{ $json.value }}', operator: 'equals', right: '={{ null }}' }] },
      }),
    ], [connect('s', 'n')]);
    const result = await run(wf, seed({ value: null }, { value: '' }));
    expect(result.status).toBe('success');
    expect(result.runData.n?.[0]?.output?.main?.[0]?.map(item => item.json)).toEqual([{ value: null }]);
  });

  it.each(['filter', 'if'])('uses v2 ordering and identical decisions beyond the hint cap in %s', async type => {
    const branch = node('n', 'draflow.' + type, 'Compare', 1, {
      conditions: { conditions: [{ left: '={{ $json.value }}', operator: 'gte', right: '3' }] },
    });
    branch.typeVersion = registry.require(branch.type).version;
    expect(branch.typeVersion).toBe(2);
    const wf = workflow([node('s', 'draflow.manualTrigger', 'Source', 0), branch], [connect('s', 'n')]);
    const values = [16, '10', '3', 2, null, '', 'bad', false, {}, [], undefined];
    const items = [...values.map(value => value === undefined ? {} : { value }),
      ...Array.from({ length: MAX_TASK_HINTS }, () => ({})), { value: 16 }];
    const result = await run(wf, seed(...items));
    expect(result.status).toBe('success');
    const task = result.runData.n![0]!;
    expect(task.output!.main![0]!.map(item => item.json.value)).toEqual([16, '10', '3', 16]);
    expect(task.hints![0]!.data).toMatchObject({ passed: true, conditions: [{ left: 16, right: '3', passed: true }] });
    if (type === 'if') expect(task.output!.main![1]).toHaveLength(items.length - 4);
  });

  it.each([
    ['gt', '={{ $json.absent }}', 100, false],
    ['lte', '={{ null }}', 100, false],
    ['lt', 2, '10', true],
    ['lt', 'apple', 'pear', true],
    ['gte', 0, ' ', false],
    ['gte', true, 0, false],
    ['gte', '1e999', '1', false],
    ['exists', '={{ $json.absent }}', true, false],
    ['notExists', '={{ $json.absent }}', true, true],
    ['isEmpty', '', true, true],
    ['equals', '={{ null }}', 'null', false],
  ])('v2 loose %s with %j and %j', async (operator, left, right, passed) => {
    const branch = node('n', 'draflow.if', 'Compare', 1, {
      looseTypeValidation: true, conditions: { conditions: [{ left, operator, right }] },
    });
    branch.typeVersion = 2;
    const wf = workflow([node('s', 'draflow.manualTrigger', 'Source', 0), branch], [connect('s', 'n')]);
    const result = await run(wf, seed({}));
    expect(result.runData.n![0]!.hints![0]!.data).toMatchObject({ passed });
  });

  it('edits fields with expressions', async () => {
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('s', 'draflow.set', 'Set', 200, {
          mode: 'manual',
          includeOtherFields: false,
          assignments: [
            { name: 'sum', value: '={{ $json.a + $json.b }}', type: 'auto' },
            { name: 'nested.label', value: 'hello', type: 'string' },
          ],
        }),
      ],
      [connect('m', 's')],
    );

    const result = await run(wf, seed({ a: 1, b: 2 }));
    expect(result.status).toBe('success');
    expect(result.runData.s?.[0]?.output?.main?.[0]?.[0]?.json).toEqual({
      sum: 3,
      nested: { label: 'hello' },
    });
  });

  it('edits fields from JSON mode', async () => {
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('s', 'draflow.set', 'Set', 200, {
          mode: 'json',
          jsonOutput: '{"x":1,"ok":true}',
        }),
      ],
      [connect('m', 's')],
    );

    const result = await run(wf, seed({ ignored: true }));
    expect(result.runData.s?.[0]?.output?.main?.[0]?.[0]?.json).toEqual({ x: 1, ok: true });
  });

  it('does not mutate upstream nested data when editing fields', async () => {
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('s', 'draflow.set', 'Set', 200, {
          mode: 'manual',
          includeOtherFields: true,
          assignments: [{ name: 'nested.x', value: 2, type: 'number' }],
        }),
      ],
      [connect('m', 's')],
    );

    const result = await run(wf, seed({ nested: { x: 1 } }));
    expect(result.status).toBe('success');
    expect(result.runData.m?.[0]?.output?.main?.[0]?.[0]?.json).toEqual({ nested: { x: 1 } });
    expect(result.runData.s?.[0]?.output?.main?.[0]?.[0]?.json).toEqual({ nested: { x: 2 } });
  });

  it('does not resolve assignment values twice', async () => {
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('s', 'draflow.set', 'Set', 200, {
          mode: 'manual',
          includeOtherFields: false,
          assignments: [{ name: 'copied', value: '={{ $json.text }}' }],
        }),
      ],
      [connect('m', 's')],
    );

    const result = await run(wf, seed({ text: '={{ 1 + 2 }}' }));
    expect(result.status).toBe('success');
    expect(result.runData.s?.[0]?.output?.main?.[0]?.[0]?.json).toEqual({
      copied: '={{ 1 + 2 }}',
    });
  });

  it('serializes date expression results as ISO strings', async () => {
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('s', 'draflow.set', 'Set', 200, {
          mode: 'manual',
          includeOtherFields: false,
          assignments: [{ name: 'when', value: '={{ $now }}' }],
        }),
      ],
      [connect('m', 's')],
    );

    const result = await run(wf, seed({}));
    const when = result.runData.s?.[0]?.output?.main?.[0]?.[0]?.json.when;
    expect(typeof when).toBe('string');
    expect(when).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('preserves binary references when editing fields', async () => {
    const binary = {
      file: { mimeType: 'text/plain', fileName: 'a.txt', id: 'bin-1' },
    };
    const options = { triggerData: { main: [[{ json: { x: 1 }, binary }]] } };

    const manual = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('s', 'draflow.set', 'Set', 200, {
          mode: 'manual',
          includeOtherFields: true,
          assignments: [],
        }),
      ],
      [connect('m', 's')],
    );
    const manualResult = await run(manual, options);
    expect(manualResult.runData.s?.[0]?.output?.main?.[0]?.[0]?.binary).toEqual(binary);

    const json = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('s', 'draflow.set', 'Set', 200, {
          mode: 'json',
          jsonOutput: '{"y":2}',
        }),
      ],
      [connect('m', 's')],
    );
    const jsonResult = await run(json, options);
    expect(jsonResult.runData.s?.[0]?.output?.main?.[0]?.[0]?.binary).toEqual(binary);
  });

  it('parses boolean strings under loose filter validation', async () => {
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('f', 'draflow.filter', 'Filter', 200, {
          looseTypeValidation: true,
          conditions: {
            combinator: 'and',
            conditions: [
              { left: '={{ $json.flag }}', operator: 'equals', right: '={{ true }}' },
            ],
          },
        }),
      ],
      [connect('m', 'f')],
    );

    const result = await run(
      wf,
      seed({ flag: 'true' }, { flag: 'false' }, { flag: '1' }, { flag: '0' }),
    );
    const output = result.runData.f?.[0]?.output?.main?.[0] ?? [];
    expect(output.map((entry) => entry.json.flag)).toEqual(['true', '1']);
  });

  it('rejects prototype-related assignment paths', async () => {
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('s', 'draflow.set', 'Set', 200, {
          mode: 'manual',
          assignments: [{ name: '__proto__.polluted', value: 'yes' }],
        }),
      ],
      [connect('m', 's')],
    );

    const result = await run(wf, seed({}));
    expect(result.status).toBe('error');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('explains each If and Filter decision with per-condition hints', async () => {
    const conditions = {
      combinator: 'or',
      conditions: [
        { left: '$json.color', operator: 'equals', right: 'green' },
        { left: '={{ $json.color }}', operator: 'equals', right: 'green' },
        { left: '={{ $json.missing }}', operator: 'exists' },
      ],
    };
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('if', 'draflow.if', 'If', 200, { conditions }),
        node('filter', 'draflow.filter', 'Filter', 200, { conditions }),
      ],
      [connect('m', 'if'), connect('m', 'filter')],
    );
    const result = await run(wf, seed({ color: 'green' }, { color: 'blue' }));
    expect(result.status).toBe('success');
    const [green, blue] = result.runData.if![0]!.hints!;
    expect(green).toMatchObject({
      code: 'condition',
      itemIndex: 0,
      data: {
        combinator: 'or', passed: true, branch: 'True',
        conditions: [
          { left: '$json.color', operator: 'equals', right: 'green', passed: false },
          { left: 'green', operator: 'equals', right: 'green', passed: true },
          { operator: 'exists', passed: false },
        ],
      },
    });
    expect(blue!.message).toBe(
      'Item 2: "$json.color" equals "green" → false or "blue" equals "green" → false or undefined exists → false → false (False)',
    );
    expect(result.runData.filter![0]!.hints!.map((hint) => (hint.data as { branch: string }).branch)).toEqual(['Kept', 'Discarded']);
  });

  it('keeps condition operands small without serializing large payloads', async () => {
    const huge = 'x'.repeat(1024 * 1024);
    const deep = { list: Array.from({ length: 50_000 }, (_, i) => ({ i })) };
    expect(snapshot(huge)).toBe(JSON.stringify(huge.slice(0, 201)).slice(0, 199) + '…');
    expect(String(snapshot(deep)).length).toBe(200);
    expect(snapshot({ a: 1, skip: undefined, when: new Date(0) })).toEqual({ a: 1, when: '1970-01-01T00:00:00.000Z' });
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(snapshot(cyclic)).toEqual({ a: 1, self: '[Circular]' });

    const items = Array.from({ length: 200 }, () => ({ body: huge }));
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('if', 'draflow.if', 'If', 200, {
          conditions: { combinator: 'and', conditions: [{ left: '={{ $json.body }}', operator: 'exists' }] },
        }),
      ],
      [connect('m', 'if')],
    );
    const result = await run(wf, seed(...items));
    const task = result.runData.if![0]!;
    expect(task.output!.main![0]).toHaveLength(200);
    expect(task.hints).toHaveLength(MAX_TASK_HINTS);
    expect(JSON.stringify(task.hints![0]!.data).length).toBeLessThan(400);
  });

  it('caps hints per task and keeps only the final attempt of a retry', async () => {
    let attempts = 0;
    let built = 0;
    const recorded: boolean[] = [];
    const noisy: NodeType = {
      type: 'test.noisy', version: 1, meta: { label: 'Noisy', category: 'core' }, parameters: [],
      ports: { inputs: [{ type: 'main' }], outputs: [{ type: 'main' }] },
      execute(ctx) {
        attempts += 1;
        for (let i = 0; i < 80; i += 1) ctx.hint({ code: 'note', message: 'attempt ' + attempts + ' #' + i });
        if (attempts === 1) throw new Error('retry me');
        // Past the limit, a lazy hint is neither built nor recorded.
        for (let i = 0; i < 3; i += 1) recorded.push(ctx.hint(() => { built += 1; return { code: 'note', message: 'lazy' }; }));
        return ctx.items.slice();
      },
    };
    const engine = new ExecutionEngine({ registry: new NodeRegistry().registerAll([...standardNodes, noisy]) });
    const wf = workflow(
      [node('m', 'draflow.manualTrigger', 'Manual', 0), { ...node('n', 'test.noisy', 'Noisy', 200), settings: { retryOnFail: true, maxTries: 2, waitBetweenTries: 0 } }],
      [connect('m', 'n')],
    );
    const result = await engine.run(wf, seed({})).done;
    const hints = result.runData.n![0]!.hints!;
    expect(hints).toHaveLength(MAX_TASK_HINTS);
    expect(hints.every((hint) => hint.message.startsWith('attempt 2 '))).toBe(true);
    expect(recorded).toEqual([false, false, false]);
    expect(built).toBe(0);
  });

  it('routes items through If branches', async () => {
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('if', 'draflow.if', 'If', 200, {
          conditions: {
            combinator: 'and',
            conditions: [{ left: '={{ $json.status }}', operator: 'equals', right: 'ok' }],
          },
        }),
        node('yes', 'draflow.set', 'Yes', 400, {
          mode: 'manual',
          includeOtherFields: false,
          assignments: [{ name: 'branch', value: 'yes' }],
        }),
        node('no', 'draflow.set', 'No', 400, {
          mode: 'manual',
          includeOtherFields: false,
          assignments: [{ name: 'branch', value: 'no' }],
        }),
      ],
      [
        connect('m', 'if'),
        connect('if', 'yes', 'main', 0),
        connect('if', 'no', 'main', 1),
      ],
    );

    const result = await run(wf, seed({ status: 'ok' }, { status: 'bad' }));
    expect(result.status).toBe('success');
    expect(result.runData.yes?.[0]?.output?.main?.[0]).toHaveLength(1);
    expect(result.runData.yes?.[0]?.output?.main?.[0]?.[0]?.json).toEqual({ branch: 'yes' });
    expect(result.runData.no?.[0]?.output?.main?.[0]).toHaveLength(1);
    expect(result.runData.no?.[0]?.output?.main?.[0]?.[0]?.json).toEqual({ branch: 'no' });
  });

  it('filters items', async () => {
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('f', 'draflow.filter', 'Filter', 200, {
          conditions: {
            combinator: 'and',
            conditions: [{ left: '={{ $json.n }}', operator: 'gt', right: '1' }],
          },
        }),
      ],
      [connect('m', 'f')],
    );

    const result = await run(wf, seed({ n: 1 }, { n: 2 }, { n: 3 }));
    expect(result.runData.f?.[0]?.output?.main?.[0]).toHaveLength(2);
  });

  it('resolves $("Node").item through filter lineage', async () => {
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('f', 'draflow.filter', 'Filter', 200, {
          conditions: {
            combinator: 'and',
            conditions: [{ left: '={{ $json.id }}', operator: 'gte', right: '1' }],
          },
        }),
        node('s', 'draflow.set', 'Set', 400, {
          mode: 'manual',
          includeOtherFields: true,
          assignments: [
            { name: 'filtered', value: '={{ $("Filter").item.json.id }}' },
            { name: 'fromManual', value: '={{ $("Manual").item.json.id }}' },
          ],
        }),
      ],
      [connect('m', 'f'), connect('f', 's')],
    );

    const result = await run(wf, seed({ id: 0 }, { id: 1 }, { id: 2 }));
    expect(result.status).toBe('success');
    const items = result.runData.s?.[0]?.output?.main?.[0] ?? [];
    expect(items.map((entry) => entry.json)).toEqual([
      { id: 1, filtered: 1, fromManual: 1 },
      { id: 2, filtered: 2, fromManual: 2 },
    ]);
  });

  it('preserves binary references through Filter and If', async () => {
    const binary = {
      file: { mimeType: 'text/plain', fileName: 'a.txt', id: 'bin-1' },
    };
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('f', 'draflow.filter', 'Filter', 200, {
          conditions: { combinator: 'and', conditions: [] },
        }),
        node('i', 'draflow.if', 'If', 400, {
          conditions: {
            combinator: 'and',
            conditions: [{ left: '={{ String($json.id) }}', operator: 'equals', right: '1' }],
          },
        }),
      ],
      [connect('m', 'f'), connect('f', 'i')],
    );

    const result = await run(wf, {
      triggerData: { main: [[{ json: { id: 1 }, binary }]] },
    });
    expect(result.status).toBe('success');
    expect(result.runData.f?.[0]?.output?.main?.[0]?.[0]?.binary).toEqual(binary);
    expect(result.runData.i?.[0]?.output?.main?.[0]?.[0]?.binary).toEqual(binary);
  });

  it.each([[1], [-1], [1, -1]].map(values => ({ values })))(
    'delivers $values through If, intermediate nodes and a single append', async ({ values }) => {
      const tag = (id: string) => node(id, 'draflow.set', id, 2, {
        assignments: [{ name: 'side', value: id }], includeOtherFields: true,
      });
      const wf = workflow([
        node('s', 'draflow.manualTrigger', 'Source', 0),
        node('i', 'draflow.if', 'If', 1, {
          conditions: { conditions: [{ left: '={{ $json.id }}', operator: 'gt', right: 0 }] },
        }),
        tag('yes'), tag('no'), node('pass', 'draflow.noOp', 'Pass', 3),
        node('join', 'draflow.merge', 'Merge', 4), node('out', 'draflow.noOp', 'Out', 5),
      ], [
        connect('s', 'i'), connect('i', 'yes'), connect('i', 'no', 'main', 1),
        connect('yes', 'join'), connect('no', 'pass'), connect('pass', 'join', 'main', 0, 1),
        connect('join', 'out'),
      ]);
      const result = await run(wf, seed(...values.map(id => ({ id }))));
      expect(result.status).toBe('success');
      expect(result.runData.join).toHaveLength(1);
      expect(result.runData.out).toHaveLength(1);
      expect(result.runData.out![0]!.output!.main![0]!.map(item => item.json))
        .toEqual(values.map(id => ({ id, side: id > 0 ? 'yes' : 'no' })));
      if (!values.includes(1)) expect(result.runData.yes).toBeUndefined();
      if (!values.includes(-1)) expect(result.runData.no).toBeUndefined();
    },
  );

  it('does not invent missing Merge inputs for disconnected ports or inactive triggers', async () => {
    const wf = workflow([
      node('s', 'draflow.manualTrigger', 'Source', 0),
      node('other', 'draflow.manualTrigger', 'Other', 0),
      node('pass', 'draflow.noOp', 'Pass', 1),
      node('join', 'draflow.merge', 'Merge', 2),
    ], [connect('s', 'join'), connect('other', 'pass')]);
    for (const connected of [false, true]) {
      if (connected) wf.connections.push(connect('pass', 'join', 'main', 0, 1));
      const result = await run(wf, { ...seed({ id: 1 }), startNodeId: 's' });
      expect(result.status).toBe('success');
      expect(result.runData.join).toBeUndefined();
    }
  });

  it.each([false, true])('propagates an empty path through a nested Merge only when fully connected (%s)', async connected => {
    const wf = workflow([
      node('s', 'draflow.manualTrigger', 'Source', 0),
      node('i', 'draflow.if', 'If', 1, {
        conditions: { conditions: [{ left: '={{ $json.id }}', operator: 'equals', right: 1 }] },
      }),
      node('pass', 'draflow.noOp', 'Pass', 2),
      node('inner', 'draflow.merge', 'Inner', 3),
      node('outer', 'draflow.merge', 'Outer', 4),
      node('out', 'draflow.noOp', 'Out', 5),
    ], [
      connect('s', 'i'), connect('i', 'pass', 'main', 1), connect('pass', 'inner'),
      connect('i', 'outer'), connect('inner', 'outer', 'main', 0, 1), connect('outer', 'out'),
    ]);
    if (connected) wf.connections.push(connect('pass', 'inner', 'main', 0, 1));
    const result = await run(wf, seed({ id: 1 }));
    expect(result.status).toBe('success');
    expect(result.runData.inner).toBeUndefined();
    if (connected) {
      expect(result.runData.outer).toHaveLength(1);
      expect(result.runData.out?.[0]?.output?.main?.[0]?.map(item => item.json)).toEqual([{ id: 1 }]);
    } else {
      expect(result.runData.outer).toBeUndefined();
      expect(result.runData.out).toBeUndefined();
    }
  });

  it.each([[1], [1, -1]].map(values => ({ values })))(
    'keeps the live path when an error edge into Merge is silent for $values', async ({ values }) => {
      const wf = workflow([
        node('s', 'draflow.manualTrigger', 'Start', 0),
        node('i', 'draflow.if', 'If', 1, {
          conditions: { conditions: [{ left: '={{ $json.id }}', operator: 'gt', right: 0 }] },
        }),
        node('a', 'draflow.noOp', 'A', 2),
        { ...node('b', 'draflow.noOp', 'B', 2), settings: { onError: 'errorOutput' } },
        node('join', 'draflow.merge', 'Merge', 3),
        node('out', 'draflow.noOp', 'Out', 4),
      ], [
        connect('s', 'i'), connect('i', 'a'), connect('i', 'b', 'main', 1),
        connect('a', 'join'), connect('b', 'join', 'error', 0, 1), connect('join', 'out'),
      ]);
      const result = await run(wf, seed(...values.map(id => ({ id }))));
      expect(result.status).toBe('success');
      expect(result.runData.join).toHaveLength(1);
      expect(result.runData.out?.[0]?.output?.main?.[0]?.map(item => item.json)).toEqual([{ id: 1 }]);
    },
  );

  it('orders ready joins by stable ID regardless of layout or default collation', async () => {
    const join = (id: string, y: number) => ({ ...node(id, 'draflow.merge', id, 1), position: { x: 1, y } });
    for (const y of [-1, 0, 1]) {
      const wf = workflow([
        node('s', 'draflow.manualTrigger', 'Start', 0), join('ä', y), join('z', 0),
      ], ['ä', 'z'].flatMap(id => [connect('s', id), connect('s', id, 'main', 0, 1)]));
      const result = await run(wf, seed({ id: 1 }));
      expect(result.status).toBe('success');
      expect(Object.keys(result.runData)).toEqual(['s', 'z', 'ä']);
    }
  });

  it('runs a merge when one input branch is empty', async () => {
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('n', 'draflow.noOp', 'Noop', 200),
        node('f', 'draflow.filter', 'Filter', 200, {
          conditions: {
            combinator: 'and',
            conditions: [{ left: '={{ $json.id }}', operator: 'gt', right: '5' }],
          },
        }),
        node('merge', 'draflow.merge', 'Merge', 400, { mode: 'append' }),
      ],
      [
        connect('m', 'n'),
        connect('m', 'f'),
        connect('n', 'merge', 'main', 0, 0),
        connect('f', 'merge', 'main', 0, 1),
      ],
    );

    const result = await run(wf, seed({ id: 1 }));
    expect(result.status).toBe('success');
    expect(result.runData.merge?.[0]?.output?.main?.[0]).toHaveLength(1);
  });

  it('tracks lineage through multiple nodes after a filter', async () => {
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('f', 'draflow.filter', 'Filter', 200, {
          conditions: {
            combinator: 'and',
            conditions: [{ left: '={{ $json.id }}', operator: 'equals', right: 'c' }],
          },
        }),
        node('s1', 'draflow.set', 'Set1', 400, {
          mode: 'manual',
          includeOtherFields: true,
          assignments: [],
        }),
        node('s2', 'draflow.set', 'Set2', 600, {
          mode: 'manual',
          includeOtherFields: true,
          assignments: [
            { name: 'sourceId', value: '={{ $("Manual").item.json.id }}' },
          ],
        }),
      ],
      [connect('m', 'f'), connect('f', 's1'), connect('s1', 's2')],
    );

    const result = await run(wf, seed({ id: 'a' }, { id: 'b' }, { id: 'c' }));
    expect(result.status).toBe('success');
    expect(result.runData.s2?.[0]?.output?.main?.[0]?.[0]?.json).toEqual({
      id: 'c',
      sourceId: 'c',
    });
  });

  it('merges two branches by key', async () => {
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('a', 'draflow.set', 'A', 200, {
          mode: 'manual',
          includeOtherFields: true,
          assignments: [{ name: 'group', value: 'a' }],
        }),
        node('b', 'draflow.set', 'B', 200, {
          mode: 'manual',
          includeOtherFields: true,
          assignments: [{ name: 'group', value: 'b' }],
        }),
        node('merge', 'draflow.merge', 'Merge', 400, {
          mode: 'mergeByKey',
          key: 'id',
          joinMode: 'outer',
        }),
      ],
      [
        connect('m', 'a'),
        connect('m', 'b'),
        connect('a', 'merge', 'main', 0, 0),
        connect('b', 'merge', 'main', 0, 1),
      ],
    );

    const result = await run(wf, seed({ id: 1 }, { id: 2 }));
    expect(result.status).toBe('success');
    const output = result.runData.merge?.[0]?.output?.main?.[0] ?? [];
    expect(output).toHaveLength(2);
    expect(output[0]?.json).toEqual({ id: 1, group: 'b' });
    expect(output[1]?.json).toEqual({ id: 2, group: 'b' });
  });

  it('tracks lineage through an append merge', async () => {
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('left', 'draflow.filter', 'Left', 200, {
          conditions: {
            combinator: 'and',
            conditions: [{ left: '={{ $json.id }}', operator: 'equals', right: 'a' }],
          },
        }),
        node('right', 'draflow.filter', 'Right', 200, {
          conditions: {
            combinator: 'and',
            conditions: [{ left: '={{ $json.id }}', operator: 'equals', right: 'b' }],
          },
        }),
        node('merge', 'draflow.merge', 'Merge', 400, { mode: 'append' }),
        node('s', 'draflow.set', 'Set', 600, {
          mode: 'manual',
          includeOtherFields: true,
          assignments: [
            { name: 'sourceId', value: '={{ $("Manual").item.json.id }}' },
          ],
        }),
      ],
      [
        connect('m', 'left'),
        connect('m', 'right'),
        connect('left', 'merge', 'main', 0, 0),
        connect('right', 'merge', 'main', 0, 1),
        connect('merge', 's'),
      ],
    );

    const result = await run(wf, seed({ id: 'a' }, { id: 'b' }));
    expect(result.status).toBe('success');
    const items = result.runData.s?.[0]?.output?.main?.[0] ?? [];
    expect(items.map((entry) => entry.json)).toEqual([
      { id: 'a', sourceId: 'a' },
      { id: 'b', sourceId: 'b' },
    ]);
  });

  it('preserves binary references in merge-by-key outputs', async () => {
    const binary = {
      file: { mimeType: 'text/plain', fileName: 'a.txt', id: 'bin-1' },
    };
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('left', 'draflow.filter', 'Left', 200, {
          conditions: {
            combinator: 'and',
            conditions: [
              { left: '={{ String($json.id) }}', operator: 'lte', right: '2' },
            ],
          },
        }),
        node('right', 'draflow.filter', 'Right', 200, {
          conditions: {
            combinator: 'and',
            conditions: [
              { left: '={{ String($json.id) }}', operator: 'gte', right: '2' },
            ],
          },
        }),
        node('merge', 'draflow.merge', 'Merge', 400, {
          mode: 'mergeByKey',
          key: 'id',
          joinMode: 'outer',
        }),
      ],
      [
        connect('m', 'left'),
        connect('m', 'right'),
        connect('left', 'merge', 'main', 0, 0),
        connect('right', 'merge', 'main', 0, 1),
      ],
    );

    const result = await run(wf, {
      triggerData: {
        main: [[
          { json: { id: 1 }, binary },
          { json: { id: 2 }, binary },
          { json: { id: 3 }, binary },
        ]],
      },
    });
    expect(result.status).toBe('success');
    const output = result.runData.merge?.[0]?.output?.main?.[0] ?? [];
    expect(output).toHaveLength(3);
    expect(output.map((entry) => entry.binary)).toEqual([binary, binary, binary]);
  });

  it('calls HTTP endpoints and parses JSON', async () => {
    let requested = '';
    let method = '';
    const fetchImpl = async (input: string, init?: RequestInit): Promise<Response> => {
      requested = input;
      method = String(init?.method ?? 'GET');
      return new Response(JSON.stringify({ ok: true, items: [1, 2] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('h', 'draflow.httpRequest', 'HTTP', 200, {
          method: 'GET',
          url: 'https://example.com/data',
        }),
      ],
      [connect('m', 'h')],
    );

    const result = await run(wf, seed({}), fetchImpl);
    expect(result.status).toBe('success');
    expect(requested).toBe('https://example.com/data');
    expect(method).toBe('GET');
    expect(result.runData.h?.[0]?.output?.main?.[0]?.[0]?.json).toEqual({
      ok: true,
      items: [1, 2],
    });
  });

  it.each([1, 2])('supports bodyless DELETE while preserving stored HTTP v%i requests', async typeVersion => {
    const requests: RequestInit[] = [];
    async function send(parameters: WorkflowNode['parameters']) {
      const http = node('h', 'draflow.httpRequest', 'HTTP', 0, { method: 'DELETE', url: 'https://example.test', ...parameters });
      http.typeVersion = typeVersion;
      const result = await run(workflow([http], []), seed({ amount: 42 }), async (_, init) => {
        requests.push(init!);
        return Response.json({});
      });
      expect(result.status).toBe('success');
    }
    await send({});
    await send({ body: { id: 1 } });
    await send({ sendDeleteBody: false, body: '={{ $json.missing.value }}' });
    await send({ sendDeleteBody: true, body: { amount: '={{ $json.amount }}' } });
    await send({ method: 'POST', sendDeleteBody: false, body: { id: 2 } });
    expect(requests.map(r => r.body)).toEqual(['{}', '{"id":1}', undefined, '{"amount":42}', '{"id":2}']);
    expect(requests[2]!.headers).toEqual({});
  });

  it.each([undefined, null, 0, -1, 1.5, '1000', 300001])('rejects timeout expression result %j before sending', async ms => {
    let calls = 0;
    const http = node('h', 'draflow.httpRequest', 'HTTP', 0, {
      url: 'https://example.test', timeout: '={{ $json.ms }}',
    });
    const result = await run(workflow([http], []), seed(ms === undefined ? {} : { ms }), async () => {
      calls++;
      return Response.json({});
    });
    expect(result.error?.message).toContain('Timeout must be an integer');
    expect(calls).toBe(0);
  });

  it('handles successful bodyless responses', async () => {
    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('h', 'draflow.httpRequest', 'HTTP', 200, {
          method: 'HEAD',
          url: 'https://example.com/empty',
        }),
      ],
      [connect('m', 'h')],
    );

    const noContent = await run(
      wf,
      seed({}),
      async () =>
        new Response(null, {
          status: 204,
          statusText: 'No Content',
          headers: { 'content-type': 'application/json' },
        }),
    );
    expect(noContent.status).toBe('success');
    expect(noContent.runData.h?.[0]?.output?.main?.[0]?.[0]?.json).toEqual({});

    const emptyOk = await run(
      wf,
      seed({}),
      async () =>
        new Response('', {
          status: 200,
          statusText: 'OK',
          headers: { 'content-type': 'application/json' },
        }),
    );
    expect(emptyOk.status).toBe('success');
    expect(emptyOk.runData.h?.[0]?.output?.main?.[0]?.[0]?.json).toEqual({});
  });

  it('checks Content-Type headers case-insensitively', async () => {
    let sentHeaders: Record<string, string> = {};
    const fetchImpl = async (_input: string, init?: RequestInit): Promise<Response> => {
      sentHeaders = init?.headers as Record<string, string>;
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('h', 'draflow.httpRequest', 'HTTP', 200, {
          method: 'POST',
          url: 'https://example.com/data',
          headers: { 'CONTENT-TYPE': 'application/vnd.api+json' },
          body: { hello: 'world' },
        }),
      ],
      [connect('m', 'h')],
    );

    const result = await run(wf, seed({}), fetchImpl);
    expect(result.status).toBe('success');
    expect(sentHeaders['CONTENT-TYPE']).toBe('application/vnd.api+json');
    expect(sentHeaders['content-type']).toBeUndefined();
  });

  it('preserves whitespace in a text response', async () => {
    const wf = workflow([
      node('h', 'draflow.httpRequest', 'HTTP', 0, { url: 'https://example.com', responseFormat: 'text' }),
    ], []);
    const text = ' \n';
    const result = await run(wf, seed({}), async () => new Response(text));
    expect(result.status).toBe('success');
    expect(result.runData.h?.[0]?.output?.main?.[0]?.[0]?.json).toEqual({ data: text });
  });

  it('reports HTTP failures as node errors', async () => {
    const fetchImpl = async (): Promise<Response> =>
      new Response('nope', { status: 500, statusText: 'Server Error' });

    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('h', 'draflow.httpRequest', 'HTTP', 200, {
          url: 'https://example.com/fail',
        }),
      ],
      [connect('m', 'h')],
    );

    const result = await run(wf, seed({}), fetchImpl);
    expect(result.status).toBe('error');
    expect(result.error?.message).toMatch(/HTTP 500/);
  });

  it('keeps the HTTP timeout active while reading the body', async () => {
    const fetchImpl = async (): Promise<Response> =>
      ({
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: new Headers({ 'content-type': 'application/json' }),
        json: () => new Promise<never>(() => {}),
        text: () => new Promise<never>(() => {}),
      }) as unknown as Response;

    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        node('h', 'draflow.httpRequest', 'HTTP', 200, {
          url: 'https://example.com/stall',
          timeout: 10,
        }),
      ],
      [connect('m', 'h')],
    );

    const result = await run(wf, seed({}), fetchImpl);
    expect(result.status).toBe('error');
    expect(result.error?.message).toMatch(/timed out/);
  });

  it('routes HTTP errors to a dynamically declared error output', async () => {
    const fetchImpl = async (): Promise<Response> =>
      new Response('nope', { status: 500, statusText: 'Server Error' });

    const httpNode = node('h', 'draflow.httpRequest', 'HTTP', 200, {
      url: 'https://example.com/fail',
    });
    httpNode.settings = { onError: 'errorOutput' };

    const wf = workflow(
      [
        node('m', 'draflow.manualTrigger', 'Manual', 0),
        httpNode,
        node('handler', 'draflow.set', 'Handler', 400, {
          mode: 'manual',
          includeOtherFields: true,
          assignments: [],
        }),
      ],
      [connect('m', 'h'), connect('h', 'handler', 'error', 0)],
    );

    const result = await run(wf, seed({}), fetchImpl);
    expect(result.status).toBe('success');
    expect(result.runData.handler?.[0]?.output?.main?.[0]?.[0]?.json.error).toMatch(/HTTP 500/);
  });
});

describe('Split Out and Aggregate', () => {
  const start = node('start', 'draflow.manualTrigger', 'Start', 0);
  const split = node('split', 'draflow.splitOut', 'Split', 1);
  const aggregate = node('agg', 'draflow.aggregate', 'Aggregate', 2);

  it('preserves parent fields, element types, order and immediate input links', async () => {
    const wf = workflow([start, split, aggregate], [connect('start', 'split'), connect('split', 'agg')]);
    const result = await run(wf, seed({ id: 'empty', data: [] }, { id: 'parent', data: [{ id: 'child' }, null] },
      { id: 'second', data: [3, '3'] }));
    expect(result.status).toBe('success');
    const rows = [{ id: 'parent', data: { id: 'child' } }, { id: 'parent', data: null },
      { id: 'second', data: 3 }, { id: 'second', data: '3' }];
    const output = result.runData.split?.[0]?.output?.main?.[0];
    expect(output?.map((item) => item.json)).toEqual(rows);
    expect(output?.map((item) => item.pairedItem)).toEqual([1, 1, 2, 2].map(item => ({ item, input: 0 })));
    expect(result.runData.agg?.[0]?.output?.main?.[0]).toEqual([{
      json: { items: rows, count: 4 }, pairedItem: rows.map((_, item) => ({ item, input: 0 })),
    }]);
  });

  it('supports an explicit ancestor selection after collecting multiple rows', async () => {
    const choose = node('choose', 'draflow.set', 'Choose', 3, { assignments: [
      { name: 'firstOrigin', value: '={{ $("Start").item.json.id }}' },
      { name: 'secondLine', value: '={{ $("Split").itemMatching(1).json.data }}' },
    ] });
    const wf = workflow([start, split, aggregate, choose],
      [connect('start', 'split'), connect('split', 'agg'), connect('agg', 'choose')]);
    const result = await run(wf, seed({ id: 'empty', data: [] }, { id: 'a', data: [5] }, { id: 'b', data: [9] }));
    expect(result.runData.choose?.[0]?.output?.main?.[0]?.[0]?.json).toMatchObject({ firstOrigin: 'a', secondLine: 9 });
  });

  it('follows the contributing branch through a shared input slot after aggregation', async () => {
    const tag = (id: string) => node(id, 'draflow.set', id, 1, {
      assignments: [{ name: 'branch', value: id }],
    });
    const filter = node('filter', 'draflow.filter', 'Filter', 2, {
      conditions: { conditions: [{ left: '={{ $json.branch }}', operator: 'equals', right: 'Left' }] },
    });
    const choose = node('choose', 'draflow.set', 'Choose', 4, { assignments: [
      { name: 'origin', value: '={{ $("Left").item.json.id }}' },
      { name: 'other', value: '={{ $("Right").itemFrom("main", 0, 0) ?? "absent" }}' },
    ] });
    const wf = workflow([start, tag('Left'), tag('Right'), filter, aggregate, choose],
      [connect('start', 'Left'), connect('start', 'Right'), connect('Left', 'filter'),
        connect('Right', 'filter'), connect('filter', 'agg'), connect('agg', 'choose')]);
    const result = await run(wf, seed({ id: 'first' }, { id: 'second' }));
    const output = result.runData.choose?.[0]?.output?.main?.[0]?.[0]?.json;
    expect(output?.items).toEqual([{ id: 'first', branch: 'Left' }, { id: 'second', branch: 'Left' }]);
    expect(output?.origin).toBe('first');
    expect(output?.other).toBe('absent');
  });

  it('emits no rows for an empty array and rejects a non-array', async () => {
    const wf = workflow([start, split, aggregate], [connect('start', 'split'), connect('split', 'agg')]);
    const empty = await run(wf, seed({ data: [] }));
    expect(empty.status).toBe('success');
    expect(empty.runData.split?.[0]?.output?.main?.[0]).toEqual([]);
    expect(empty.runData.agg).toBeUndefined();
    expect((await run(wf, seed({ data: 3 }))).status).toBe('error');
  });

  it.each([{}, { amount: '4' }, { amount: null }])('rejects a missing or non-numeric sum field', async (row) => {
    const sum = node('agg', 'draflow.aggregate', 'Aggregate', 1, { sumField: 'amount' });
    expect((await run(workflow([start, sum], [connect('start', 'agg')]), seed({ amount: 2 }, row))).status).toBe('error');
  });
});

describe('strict decision inputs', () => {
  it('reports real reads in nested templates and arrow bodies, including computed clock methods', () => {
    const draft = workflow([node('if', 'draflow.if', 'Approve', 0, {
      conditions: { conditions: [
        { left: '={{ $now }}', right: '={{ $today }}' },
        { left: '={{ DateTime["now"]() }}', right: '={{ $json.at.toDateTime().diffToNow() }}' },
        { left: '={{ $json.rows.map(x => x > $vars.limit) }}', right: '=limit {{ $env.LIMIT }}' },
        { left: '={{ $execution.id }}', right: '={{ $json.at.toDateTime()[$json.method]() }}' },
      ] },
    })], []);
    const issues = inspectDeterminism(draft, registry);
    expect(issues.map(issue => issue.code)).toEqual([
      'CLOCK_INPUT', 'CLOCK_INPUT', 'CLOCK_INPUT', 'CLOCK_INPUT', 'HOST_INPUT', 'HOST_INPUT', 'HOST_INPUT', 'DYNAMIC_REFERENCE',
    ]);
    const alias = workflow([node('a', 'draflow.set', 'Copy', 0, {
      dates: '={{ [1].map(DateTime.fromMillis(0).diffToNow) }}',
    })], []);
    expect(inspectDeterminism(alias, registry)[0]?.code).toBe('CLOCK_INPUT');
    expect(issues[4]).toMatchObject({ nodeId: 'if', path: 'parameters.conditions.conditions[2].left' });
    expect(validateWorkflow(draft, registry).ok).toBe(true);
    draft.settings.determinism = 'strict';
    expect(validateWorkflow(draft, registry).ok).toBe(false);
    draft.nodes[0]!.parameters = {
      label: 'literal $env, $today', at: '={{ DateTime.fromMillis($json.at).toISO() }}',
      value: '={{ $json.$now ?? "$vars" }}', list: '={{ $json.rows.map($env => $env.value) }}',
    };
    expect(inspectDeterminism(draft, registry)).toEqual([]);
  });

  it('allows fixed terminal calls but blocks external control flow and indirect references', () => {
    const input = node('event', 'draflow.manualTrigger', 'Event', 0);
    const fetch = node('http', 'draflow.httpRequest', 'API', 100, { url: 'https://example.test' });
    const next = node('next', 'draflow.set', 'Arguments', 200);
    const draft = workflow([input, fetch, next], [connect('event', 'http')]);
    expect(inspectDeterminism(draft, registry)).toEqual([]);
    draft.connections.push(connect('http', 'next', 'error'));
    expect(inspectDeterminism(draft, registry)).toMatchObject([{ nodeId: 'next', code: 'EXTERNAL_RESULT' }]);
    draft.connections.pop();
    for (const expression of ["$('API').first()", "$items('API')", '$node.API', "$('http').first()", '$node["API"]']) {
      next.parameters = { operationId: '={{ ' + expression + ' }}' };
      expect(inspectDeterminism(draft, registry)).toMatchObject([{ path: 'parameters.operationId', code: 'EXTERNAL_RESULT' }]);
    }
    next.parameters = { operationId: '={{ $($json.name) }}' };
    expect(inspectDeterminism(draft, registry)[0]?.code).toBe('DYNAMIC_REFERENCE');
    next.parameters = { operationId: '={{ $("Event").first().json.id }}' };
    expect(inspectDeterminism(draft, registry)).toEqual([]);
    next.parameters = { operationId: '={{ $env. }}' };
    expect(inspectDeterminism(draft, registry)[0]?.code).toBe('INVALID_EXPRESSION');
  });
});
