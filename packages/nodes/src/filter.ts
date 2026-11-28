import type { FilterValue, Item, JsonValue, NodeType } from '@draflow/core';
import { describeFilter, explainFilter, pairing } from './helpers.js';

export const filterNode: NodeType = {
  type: 'draflow.filter',
  version: 1,
  meta: {
    label: 'Filter',
    category: 'transform',
    description: 'Keep only items that match the conditions',
    icon: 'filter',
  },
  ports: {
    inputs: [{ type: 'main', required: true }],
    outputs: [{ type: 'main' }],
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
    },
  ],
  async execute(ctx) {
    const output: Item[] = [];

    await ctx.each((input, itemCtx, index) => {
      const filter = itemCtx.param<FilterValue>('conditions', {
        combinator: 'and',
        conditions: [],
      });
      const loose = itemCtx.param<boolean>('looseTypeValidation', false);
      const trace = explainFilter(filter, loose);
      ctx.hint({ code: 'condition', itemIndex: index, message: describeFilter(trace, index) + (trace.passed ? ' (kept)' : ' (discarded)'),
        data: { ...trace, branch: trace.passed ? 'Kept' : 'Discarded' } as unknown as JsonValue });
      if (trace.passed) {
        output.push({ ...input, pairedItem: pairing(input, index) });
      }
    });

    return output;
  },
};
