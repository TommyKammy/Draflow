import { inspectDeterminism } from './determinism.js';
import { WorkflowValidationError } from './errors.js';
import { isErrorModeSupported, type NodeRegistry } from './registry.js';
import type { Connection, ValidationIssue, ValidationResult, Workflow, WorkflowNode } from './types.js';
import { isParameterVisible } from './parameters.js';
import { isPlainObject, isUnsafeObjectKey } from './utils.js';

export function validateWorkflow(
  workflow: Workflow,
  registry?: NodeRegistry,
): ValidationResult {
  const issues: ValidationIssue[] = [];

  if (workflow.schema !== 'draflow/v1') {
    issues.push({
      severity: 'error',
      code: 'SCHEMA_VERSION',
      message: `Unsupported workflow schema "${String(workflow.schema)}"`,
      path: 'schema',
    });
  }

  if (workflow.settings?.determinism === 'strict') issues.push(...inspectDeterminism(workflow, registry));
  else if (workflow.settings?.determinism !== undefined)
    issues.push({ severity: 'error', code: 'INVALID_DETERMINISM', path: 'settings.determinism',
      message: 'settings.determinism must be strict' });

  const joinOrder = workflow.settings?.joinOrder;
  if (joinOrder !== undefined && joinOrder !== 'id-v1' && joinOrder !== 'canvas-v1') {
    issues.push({
      severity: 'error', code: 'INVALID_JOIN_ORDER', path: 'settings.joinOrder',
      message: 'settings.joinOrder must be id-v1 or canvas-v1',
    });
  }

  for (const key of ['executionTimeout', 'maxItemsPerNode'] as const) {
    const value = workflow.settings?.[key];
    if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0)) {
      issues.push({
        severity: 'error', code: 'INVALID_EXECUTION_LIMIT', path: `settings.${key}`,
        message: `settings.${key} must be a positive safe integer`,
      });
    }
  }

  const ids = new Set<string>();
  const names = new Set<string>();

  for (const node of workflow.nodes) {
    if (isUnsafeObjectKey(node.id)) {
      issues.push({
        severity: 'error',
        code: 'UNSAFE_NODE_ID',
        message: `Unsafe node id "${node.id}"`,
        nodeId: node.id,
      });
    }

    if (ids.has(node.id)) {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_NODE_ID',
        message: `Duplicate node id "${node.id}"`,
        nodeId: node.id,
      });
    }
    ids.add(node.id);

    if (names.has(node.name)) {
      issues.push({
        severity: 'error',
        code: 'DUPLICATE_NODE_NAME',
        message: `Duplicate node name "${node.name}"`,
        nodeId: node.id,
        path: 'name',
      });
    }
    names.add(node.name);

    const nodeType = Number.isFinite(node.typeVersion) ? registry?.get(node.type, node.typeVersion) : undefined;
    if (registry !== undefined && nodeType === undefined) {
      issues.push({
        severity: 'error',
        code: 'NODE_TYPE_NOT_FOUND',
        message: `Node type "${node.type}" (version ${node.typeVersion}) is not registered`,
        nodeId: node.id,
        path: 'type',
      });
      continue;
    }

    if (nodeType !== undefined) {
      const onError = node.settings?.onError;
      if (onError !== undefined && !isErrorModeSupported(nodeType, onError)) {
        issues.push({
          severity: 'error',
          code: 'ON_ERROR_UNSUPPORTED',
          message: `Node "${node.name}" does not support On Error "${onError}"`,
          nodeId: node.id,
          path: 'settings.onError',
        });
      }
      for (const parameter of nodeType.parameters) {
        if (parameter.literal === true && containsExpression(node.parameters[parameter.name])) {
          issues.push({
            severity: 'error',
            code: 'LITERAL_PARAMETER_EXPRESSION',
            message: `Parameter "${parameter.name}" of node "${node.name}" must be a literal value, not an expression`,
            nodeId: node.id,
            path: `parameters.${parameter.name}`,
          });
        }
      }
      for (const parameter of nodeType.parameters) {
        if (parameter.required !== true) continue;
        if (!isParameterVisible(parameter, node, nodeType)) continue;
        const value = node.parameters[parameter.name];
        if (value === undefined || value === null || value === '') {
          issues.push({
            severity: 'warning',
            code: 'REQUIRED_PARAMETER_MISSING',
            message: `Required parameter "${parameter.name}" is empty`,
            nodeId: node.id,
            path: `parameters.${parameter.name}`,
          });
        }
      }
    }
  }

  for (const connection of workflow.connections) {
    validateConnection(connection, workflow, registry, issues);
  }

  if (registry !== undefined) issues.push(...pinDataIssues(workflow, workflow.pinData, registry));

  return { ok: !issues.some((issue) => issue.severity === 'error'), issues };
}

function validateConnection(
  connection: Connection,
  workflow: Workflow,
  registry: NodeRegistry | undefined,
  issues: ValidationIssue[],
): void {
  const from = workflow.nodes.find((node) => node.id === connection.from.node);
  const to = workflow.nodes.find((node) => node.id === connection.to.node);

  if (from === undefined) {
    issues.push({
      severity: 'error',
      code: 'CONNECTION_SOURCE_MISSING',
      message: `Connection "${connection.id}" starts at unknown node "${connection.from.node}"`,
      connectionId: connection.id,
    });
    return;
  }
  if (to === undefined) {
    issues.push({
      severity: 'error',
      code: 'CONNECTION_TARGET_MISSING',
      message: `Connection "${connection.id}" ends at unknown node "${connection.to.node}"`,
      connectionId: connection.id,
    });
    return;
  }

  if (
    !Number.isInteger(connection.from.index) ||
    !Number.isInteger(connection.to.index) ||
    connection.from.index < 0 ||
    connection.to.index < 0
  ) {
    issues.push({
      severity: 'error',
      code: 'CONNECTION_INDEX',
      message: `Connection "${connection.id}" must use nonnegative integer port indices`,
      connectionId: connection.id,
    });
  }

  if (registry === undefined) return;

  const fromType = registry.get(from.type, from.typeVersion);
  const toType = registry.get(to.type, to.typeVersion);

  if (fromType !== undefined) {
    const outputs = fromType.ports.outputs.filter((port) => port.type === connection.from.port);
    const dynamicErrorOutput =
      connection.from.port === 'error' && from.settings?.onError === 'errorOutput';

    if (outputs.length === 0 && !dynamicErrorOutput) {
      issues.push({
        severity: 'error',
        code: 'OUTPUT_PORT_MISSING',
        message: `Node "${from.name}" has no output port "${connection.from.port}"`,
        nodeId: from.id,
        connectionId: connection.id,
      });
    } else if (outputs.length > 0 && connection.from.index >= outputs.length) {
      issues.push({
        severity: 'error',
        code: 'OUTPUT_INDEX',
        message: `Node "${from.name}" has no output "${connection.from.port}[${connection.from.index}]"`,
        nodeId: from.id,
        connectionId: connection.id,
      });
    } else if (outputs.length === 0 && dynamicErrorOutput && connection.from.index !== 0) {
      issues.push({
        severity: 'error',
        code: 'OUTPUT_INDEX',
        message: `Node "${from.name}" has no output "${connection.from.port}[${connection.from.index}]"`,
        nodeId: from.id,
        connectionId: connection.id,
      });
    }
  }

  if (toType !== undefined) {
    const inputs = toType.ports.inputs.filter((port) => port.type === connection.to.port);
    if (inputs.length === 0) {
      issues.push({
        severity: 'error',
        code: 'INPUT_PORT_MISSING',
        message: `Node "${to.name}" has no input port "${connection.to.port}"`,
        nodeId: to.id,
        connectionId: connection.id,
      });
    } else if (connection.to.index >= inputs.length) {
      issues.push({
        severity: 'error',
        code: 'INPUT_INDEX',
        message: `Node "${to.name}" has no input "${connection.to.port}[${connection.to.index}]"`,
        nodeId: to.id,
        connectionId: connection.id,
      });
    }
  }
}

/** Whether a stored parameter value holds a string the engine would read as an expression. */
function containsExpression(value: unknown): boolean {
  if (typeof value === 'string') return value.startsWith('=');
  if (Array.isArray(value)) return value.some(containsExpression);
  if (isPlainObject(value)) return Object.values(value).some(containsExpression);
  return false;
}

/**
 * Pin data for nodes whose type declares `pinnable: false`. Their output must come from
 * executing them, so pinned items could only stand in for a decision never made.
 */
export function pinDataIssues(
  workflow: Workflow,
  pinData: Readonly<Record<string, unknown>> | undefined,
  registry: NodeRegistry,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const nodeId of Object.keys(pinData ?? {})) {
    const node = workflow.nodes.find((candidate) => candidate.id === nodeId);
    if (node === undefined) continue;
    if (registry.get(node.type, node.typeVersion)?.pinnable === false) {
      issues.push({
        severity: 'error',
        code: 'PIN_NOT_ALLOWED',
        message: `Node "${node.name}" cannot be pinned: its output must come from executing it`,
        nodeId: node.id,
        path: 'pinData',
      });
    }
  }
  return issues;
}

export function assertValidWorkflow(workflow: Workflow, registry?: NodeRegistry): void {
  const result = validateWorkflow(workflow, registry);
  if (!result.ok) {
    const message = result.issues
      .filter((issue) => issue.severity === 'error')
      .map((issue) => issue.message)
      .join('; ');
    throw new WorkflowValidationError(message || 'Workflow is invalid');
  }
}

export function isWorkflow(value: unknown): value is Workflow {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { schema?: unknown }).schema === 'draflow/v1'
  );
}

export function nodeById(workflow: Workflow, nodeId: string): WorkflowNode | undefined {
  return workflow.nodes.find((node) => node.id === nodeId);
}

export function nodeByName(workflow: Workflow, name: string): WorkflowNode | undefined {
  return workflow.nodes.find((node) => node.name === name);
}
