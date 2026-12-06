import { NodeTypeNotFoundError } from './errors.js';
import type { NodeType, ParamSchema } from './node.js';
import type { NodeSettings, OnErrorMode, WorkflowNode } from './types.js';

const DEFAULT_SETTINGS: Required<Omit<NodeSettings, 'onError'>> & { onError: NonNullable<NodeSettings['onError']> } = {
  executeOnce: false,
  alwaysOutputData: false,
  retryOnFail: false,
  maxTries: 3,
  waitBetweenTries: 1000,
  onError: 'stop',
};

export class NodeRegistry {
  readonly #versions = new Map<string, NodeType[]>();

  register(nodeType: NodeType): this {
    const nested = nestedLiteralField(nodeType.parameters);
    if (nested !== undefined) {
      throw new Error(
        `Node type "${nodeType.type}" version ${nodeType.version} sets literal on nested field "${nested}"; ` +
          'only top-level parameters can be literal',
      );
    }
    const unusable = unusableParameterSet(nodeType);
    if (unusable !== undefined) {
      throw new Error(`Node type "${nodeType.type}" version ${nodeType.version} ${unusable}`);
    }
    const existing = this.#versions.get(nodeType.type) ?? [];
    if (existing.some((entry) => entry.version === nodeType.version)) {
      throw new Error(
        `Node type "${nodeType.type}" version ${nodeType.version} is already registered`,
      );
    }
    existing.push(nodeType);
    existing.sort((a, b) => a.version - b.version);
    this.#versions.set(nodeType.type, existing);
    return this;
  }

  registerAll(nodeTypes: Iterable<NodeType>): this {
    for (const nodeType of nodeTypes) this.register(nodeType);
    return this;
  }

  get(type: string, version?: number): NodeType | undefined {
    const versions = this.#versions.get(type);
    if (versions === undefined || versions.length === 0) return undefined;
    if (version === undefined) return versions[versions.length - 1];
    const exact = versions.find((entry) => entry.version === version);
    if (exact !== undefined) return exact;
    for (let index = versions.length - 1; index >= 0; index -= 1) {
      const entry = versions[index];
      if (entry !== undefined && entry.version < version) return entry;
    }
    return undefined;
  }

  require(type: string, version?: number): NodeType {
    const nodeType = this.get(type, version);
    if (nodeType === undefined) throw new NodeTypeNotFoundError(type, version);
    return nodeType;
  }

  has(type: string, version?: number): boolean {
    return this.get(type, version) !== undefined;
  }

  list(): NodeType[] {
    return [...this.#versions.values()].flat().sort((a, b) => {
      if (a.meta.category !== b.meta.category) {
        return a.meta.category.localeCompare(b.meta.category);
      }
      return a.meta.label.localeCompare(b.meta.label);
    });
  }

  types(): string[] {
    return [...this.#versions.keys()];
  }
}

/**
 * The node's settings with defaults applied. With its node type, an `onError` mode the
 * type does not support (see `NodeType.errorModes`) resolves to `'stop'`.
 */
export function resolveNodeSettings(node: WorkflowNode, nodeType?: NodeType): Required<NodeSettings> {
  const settings = node.settings ?? {};
  const onError = settings.onError ?? DEFAULT_SETTINGS.onError;
  return {
    executeOnce: settings.executeOnce ?? DEFAULT_SETTINGS.executeOnce,
    alwaysOutputData: settings.alwaysOutputData ?? DEFAULT_SETTINGS.alwaysOutputData,
    retryOnFail: settings.retryOnFail ?? DEFAULT_SETTINGS.retryOnFail,
    maxTries: clampInt(settings.maxTries ?? DEFAULT_SETTINGS.maxTries, 2, 5),
    waitBetweenTries: clampInt(
      settings.waitBetweenTries ?? DEFAULT_SETTINGS.waitBetweenTries,
      0,
      5000,
    ),
    onError: isErrorModeSupported(nodeType, onError) ? onError : 'stop',
  };
}

/** Field types a parameter set may fill: one value each, which the editor can check whole. */
const SETTABLE = new Set(['string', 'text', 'code', 'number', 'boolean', 'select', 'json', 'hidden']);

/** Why a node type's parameter sets cannot be used, if they cannot. */
function unusableParameterSet(nodeType: NodeType): string | undefined {
  const names = new Set<string>();
  const taken = new Set<string>();
  const fields = new Map(nodeType.parameters.map((parameter) => [parameter.name, parameter]));
  for (const set of nodeType.parameterSets ?? []) {
    if (names.has(set.name)) return `declares parameter set "${set.name}" twice`;
    names.add(set.name);
    if (set.parameters.length === 0) return `declares parameter set "${set.name}" without parameters`;
    for (const name of set.parameters) {
      const field = fields.get(name);
      if (field === undefined || field.type === 'notice' || field.type === 'callout') {
        return `names "${name}" in parameter set "${set.name}", which is not a top-level parameter`;
      }
      if (!SETTABLE.has(field.type)) {
        return `names "${name}" (${field.type}) in parameter set "${set.name}"; a set fills only ${[...SETTABLE].join(', ')} parameters`;
      }
      if (taken.has(name)) return `names "${name}" in more than one parameter set`;
      taken.add(name);
    }
  }
  return undefined;
}

/** The path of the first field inside a collection that sets `literal`, if any. */
function nestedLiteralField(parameters: readonly ParamSchema[], parent?: string): string | undefined {
  for (const parameter of parameters) {
    const path = parent === undefined ? parameter.name : `${parent}.${parameter.name}`;
    if (parent !== undefined && parameter.literal === true) return path;
    if (parameter.type === 'collection' || parameter.type === 'fixedCollection') {
      const found = nestedLiteralField(parameter.fields, path);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** Whether a node type supports an `onError` mode. `'stop'` is always supported. */
export function isErrorModeSupported(nodeType: NodeType | undefined, mode: OnErrorMode): boolean {
  return mode === 'stop' || nodeType?.errorModes === undefined || nodeType.errorModes.includes(mode);
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}
