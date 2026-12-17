import type { FilterValue, Item, NodeType } from '@draflow/core';
import { decideWithHint, pairing } from './helpers.js';

const createIf = (version: 1 | 2): NodeType => ({
  type: 'draflow.if',
  version,
  determinism: { kind: 'pure', implementationId: 'draflow/v1' },
  meta: {
    label: 'If',
    category: 'flow',
    description: 'Route items into a true branch or a false branch',
    icon: 'git-branch',
  },
  ports: {
    inputs: [{ type: 'main', required: true }],
    outputs: [
      { type: 'main', label: 'True' },
      { type: 'main', label: 'False' },
    ],
  },
  parameters: [
    {
      name: 'conditions',
      label: 'Conditions',
      type: 'filter',
      default: { combinator: 'and', conditions: [] },
      maxConditions: 20,
      allowedCombinators: ['and', 'or'],
    },
    {
      name: 'looseTypeValidation',
      label: 'Loose Type Validation',
      type: 'boolean',
      default: false,
      description: 'Convert values where required before comparing',
    },
  ],
  async execute(ctx) {
    const passed: Item[] = [];
    const failed: Item[] = [];

    await ctx.each((input, itemCtx, index) => {
      const filter = itemCtx.param<FilterValue>('conditions', {
        combinator: 'and',
        conditions: [],
      });
      const loose = itemCtx.param<boolean>('looseTypeValidation', false);
      const match = decideWithHint(ctx, filter, loose, index, ['True', 'False'], version);
      const target = match ? passed : failed;
      target.push({ ...input, pairedItem: pairing(input, index) });
    });

    return { main: [passed, failed] };
  },
});

export const ifNode = createIf(1);
export const ifNodeV2 = createIf(2);
