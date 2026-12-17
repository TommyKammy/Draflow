import { describe, expect, it } from 'vitest';
import { NodeRegistry } from '../src/registry.js';
import {
  createConnection,
  createNode,
  createWorkflow,
  parseWorkflow,
  serializeWorkflow,
} from '../src/serialize.js';
import { validateWorkflow } from '../src/validate.js';
import type { NodeType } from '../src/node.js';

const nodeType: NodeType = {
  type: 'test.node',
  version: 1,
  meta: { label: 'Test', category: 'core' },
  ports: { inputs: [{ type: 'main' }], outputs: [{ type: 'main' }] },
  parameters: [
    { name: 'value', label: 'Value', type: 'string', default: '', required: true },
  ],
};

describe('serialize', () => {
  it('round-trips a workflow', () => {
    const a = createNode({ id: 'a', type: 'test.node', name: 'A', parameters: { value: 'x' } });
    const b = createNode({ id: 'b', type: 'test.node', name: 'B', parameters: { value: 'y' } });
    const workflow = createWorkflow({
      id: 'wf',
      name: 'Test',
      nodes: [a, b],
      connections: [
        createConnection({ node: 'a', port: 'main', index: 0 }, { node: 'b', port: 'main', index: 0 }),
      ],
      settings: { timezone: 'Asia/Tokyo', executionTimeout: 1000, joinOrder: 'id-v1' },
    });

    const parsed = parseWorkflow(serializeWorkflow(workflow));
    expect(parsed).toEqual(workflow);
  });

  it('rejects unknown schemas', () => {
    expect(() => parseWorkflow({ schema: 'other/v1' })).toThrow(/Unsupported workflow schema/);
  });

  it('validates node types and required parameters', () => {
    const registry = new NodeRegistry().register(nodeType);
    const workflow = createWorkflow({
      nodes: [
        createNode({ id: 'a', type: 'test.node', name: 'A', parameters: {} }),
        createNode({ id: 'b', type: 'test.node', name: 'B', parameters: { value: 'ok' } }),
      ],
      connections: [
        createConnection({ node: 'a', port: 'main', index: 0 }, { node: 'b', port: 'main', index: 0 }),
      ],
    });

    const result = validateWorkflow(workflow, registry);
    expect(result.ok).toBe(true);
    expect(result.issues.some((issue) => issue.code === 'REQUIRED_PARAMETER_MISSING')).toBe(true);
  });

  it('preserves pinned item binary references and pairing', () => {
    const workflow = createWorkflow({
      id: 'wf-pinned',
      name: 'Pinned',
      nodes: [createNode({ id: 'a', type: 'test.node', name: 'A' })],
      pinData: {
        a: [
          {
            json: { x: 1 },
            binary: {
              file: {
                mimeType: 'text/plain',
                fileName: 'a.txt',
                byteSize: 3,
                id: 'bin-1',
              },
            },
            pairedItem: { item: 2, input: 0 },
          },
        ],
      },
    });

    const parsed = parseWorkflow(serializeWorkflow(workflow));
    expect(parsed.pinData?.a?.[0]).toEqual(workflow.pinData?.a?.[0]);
  });

  it('allows the dynamic error output when onError is errorOutput', () => {
    const sourceType: NodeType = {
      ...nodeType,
      type: 'test.source',
      ports: { inputs: [{ type: 'main' }], outputs: [{ type: 'main' }] },
    };
    const handlerType: NodeType = {
      ...nodeType,
      type: 'test.handler',
      parameters: [],
    };
    const registry = new NodeRegistry().registerAll([sourceType, handlerType]);

    const source = createNode({
      id: 's',
      type: 'test.source',
      name: 'Source',
      settings: { onError: 'errorOutput' },
    });
    const handler = createNode({ id: 'h', type: 'test.handler', name: 'Handler' });
    const workflow = createWorkflow({
      nodes: [source, handler],
      connections: [
        createConnection({ node: 's', port: 'error', index: 0 }, { node: 'h', port: 'main', index: 0 }),
      ],
    });

    const result = validateWorkflow(workflow, registry);
    expect(result.ok).toBe(true);
  });

  it('rejects an On Error mode the node type does not support', () => {
    const guarded: NodeType = { ...nodeType, type: 'test.guarded', errorModes: ['errorOutput'] };
    const registry = new NodeRegistry().registerAll([nodeType, guarded]);
    const settings = (type: string, onError: 'stop' | 'continue' | 'errorOutput') =>
      createNode({ id: `${type}-${onError}`, type, name: `${type} ${onError}`, parameters: { value: 'v' }, settings: { onError } });
    const workflow = createWorkflow({
      nodes: [
        settings('test.guarded', 'continue'),
        settings('test.guarded', 'errorOutput'),
        settings('test.guarded', 'stop'),
        settings('test.node', 'continue'),
      ],
    });

    const result = validateWorkflow(workflow, registry);
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([
      {
        severity: 'error',
        code: 'ON_ERROR_UNSUPPORTED',
        message: 'Node "test.guarded continue" does not support On Error "continue"',
        nodeId: 'test.guarded-continue',
        path: 'settings.onError',
      },
    ]);
  });

  it('rejects expressions in literal parameters, and only there', () => {
    const pinned: NodeType = {
      ...nodeType,
      type: 'test.pinned',
      parameters: [
        { name: 'id', label: 'Id', type: 'string', literal: true },
        { name: 'table', label: 'Table', type: 'json', literal: true },
        { name: 'free', label: 'Free', type: 'string', noExpression: true },
      ],
    };
    const registry = new NodeRegistry().register(pinned);
    const make = (id: string, parameters: Record<string, unknown>) =>
      createNode({ id, type: 'test.pinned', name: id, parameters: parameters as never });
    const workflow = createWorkflow({
      nodes: [
        make('ok', { id: 'rule.a', table: { rows: ['a', 1, null] }, free: '={{ $json.x }}' }),
        make('top', { id: '={{ $json.rule }}' }),
        make('nested', { table: { rows: ['a', '=b'] } }),
      ],
    });

    const result = validateWorkflow(workflow, registry);
    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => [issue.code, issue.nodeId, issue.path])).toEqual([
      ['LITERAL_PARAMETER_EXPRESSION', 'top', 'parameters.id'],
      ['LITERAL_PARAMETER_EXPRESSION', 'nested', 'parameters.table'],
    ]);
  });

  it('rejects unsafe node ids during validation', () => {
    const registry = new NodeRegistry().register(nodeType);
    const workflow = createWorkflow({
      nodes: [createNode({ id: '__proto__', type: 'test.node', name: 'Unsafe' })],
    });

    const result = validateWorkflow(workflow, registry);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'UNSAFE_NODE_ID')).toBe(true);
  });

  it('rejects fractional connection indices', () => {
    const registry = new NodeRegistry().register(nodeType);
    const workflow = createWorkflow({
      nodes: [
        createNode({ id: 'a', type: 'test.node', name: 'A', parameters: { value: 'a' } }),
        createNode({ id: 'b', type: 'test.node', name: 'B', parameters: { value: 'b' } }),
      ],
      connections: [
        createConnection(
          { node: 'a', port: 'main', index: 0.5 },
          { node: 'b', port: 'main', index: 0 },
        ),
      ],
    });

    const result = validateWorkflow(workflow, registry);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'CONNECTION_INDEX')).toBe(true);
    expect(() => parseWorkflow(serializeWorkflow(workflow))).toThrow(/nonnegative integer/);
  });

  it('rejects duplicate names and unknown types as errors', () => {
    const registry = new NodeRegistry().register(nodeType);
    const workflow = createWorkflow({
      nodes: [
        createNode({ id: 'a', type: 'test.node', name: 'Same' }),
        createNode({ id: 'b', type: 'missing.node', name: 'Same' }),
      ],
    });

    const result = validateWorkflow(workflow, registry);
    expect(result.ok).toBe(false);
    expect(result.issues.some((issue) => issue.code === 'DUPLICATE_NODE_NAME')).toBe(true);
    expect(result.issues.some((issue) => issue.code === 'NODE_TYPE_NOT_FOUND')).toBe(true);
  });
});
