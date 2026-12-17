import type { Expr, MemberExpr } from './expression/ast.js';
import { parseExpressionSource } from './expression/parser.js';
import { compileTemplate } from './expression/template.js';
import type { NodeRegistry } from './registry.js';
import type { ValidationIssue, Workflow, WorkflowNode } from './types.js';

function memberName(expr: MemberExpr) {
  if (!expr.computed && expr.property.type === 'Identifier') return expr.property.name;
  if (expr.property.type === 'Literal') return String(expr.property.value);
  return undefined;
}

type Report = (code: string, reason: string) => void;

/** Walk the same syntax the engine evaluates. Literal text, object keys and local
 * arrow bindings are not host inputs. Reject indirect access we cannot prove safe. */
function inspectExpression(root: Expr, external: Set<string>, report: Report) {
  function reference(name: unknown) {
    if (typeof name !== 'string') report('DYNAMIC_REFERENCE', 'Use a literal node name');
    else if (external.has(name)) report('EXTERNAL_RESULT', `Freeze the result of "${name}" in the event first`);
  }
  function visit(expr: Expr, locals: string[], parent?: Expr): void {
    const child = (value: Expr) => visit(value, locals, expr);
    switch (expr.type) {
      case 'Literal': return;
      case 'Identifier': {
        const { name } = expr;
        if (locals.includes(name)) return;
        const member = parent?.type === 'Member' && parent.object === expr ? memberName(parent) : undefined;
        if (name === '$now' || name === '$today' ||
          (name === 'DateTime' && member !== 'fromISO' && member !== 'fromMillis'))
          report('CLOCK_INPUT', `Use an event timestamp instead of ${name}`);
        if (name === '$env' || name === '$vars' || name === '$execution')
          report('HOST_INPUT', `Supply ${name} values as explicit event fields`);
        if (name === '$node') reference(member);
        if (name === '$' || name === '$items') {
          const call = parent?.type === 'Call' && parent.callee === expr ? parent : undefined;
          if (name === '$items' && call?.args.length === 0) return;
          const arg = call?.args[0];
          reference(arg?.type === 'Literal' ? arg.value : undefined);
        }
        return;
      }
      case 'Member': {
        const method = memberName(expr);
        // A date method is a bound function and may be invoked later, e.g. by map().
        if (method === 'diffToNow')
          report('CLOCK_INPUT', 'Compare against an explicit event timestamp instead of diffToNow');
        if (method === undefined && !(expr.object.type === 'Identifier' && expr.object.name === '$node'))
          report('DYNAMIC_REFERENCE', 'Use a literal property or method name');
        child(expr.object);
        if (expr.computed) child(expr.property);
        return;
      }
      case 'Arrow': return visit(expr.body, [...locals, ...expr.params], expr);
      case 'Call': child(expr.callee); expr.args.forEach(child); return;
      case 'Unary': return child(expr.argument);
      case 'Logical':
      case 'Binary': child(expr.left); child(expr.right); return;
      case 'Conditional': child(expr.test); child(expr.consequent); child(expr.alternate); return;
      case 'Array': expr.elements.forEach(child); return;
      case 'Object': expr.properties.forEach(property => child(property.value)); return;
    }
  }
  visit(root, []);
}

/** Preflight any draft without executing it. Strict workflows also run this as
 * part of normal validation. The registry, not the draft, declares node behavior. */
export function inspectDeterminism(workflow: Workflow, registry?: NodeRegistry): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  function at(path: string, node?: WorkflowNode): Report {
    return (code, reason) => issues.push({
      severity: 'error', code, path, ...(node && { nodeId: node.id }),
      message: (node ? node.name + ' ' : '') + path + ': ' + reason,
    });
  }
  if (workflow.settings?.joinOrder === 'canvas-v1')
    at('settings.joinOrder')('UNSTABLE_ORDER', 'Use id-v1 for stable join ordering');
  if (workflow.settings?.timezone !== undefined && workflow.settings.timezone !== 'UTC')
    at('settings.timezone')('HOST_TIMEZONE', 'Use UTC and include local business dates in the event');

  const external = new Map<string, string>();
  for (const node of workflow.nodes) {
    if (node.disabled) continue;
    const type = registry?.get(node.type, node.typeVersion);
    const spec = type?.determinism;
    if (!type || typeof spec?.implementationId !== 'string' || !spec.implementationId.trim() ||
        !['input', 'pure', 'external'].includes(spec.kind) ||
        (spec.kind !== 'external' && (type.meta.externalEffect === 'read' || type.meta.externalEffect === 'write')) ||
        (spec.kind === 'input') !== (type.meta.category === 'trigger')) {
      at('type', node)('UNDECLARED_NODE', `Declare the behavior and implementation of ${node.type}@${node.typeVersion}`);
      continue;
    }
    if (node.implementationId !== undefined && node.implementationId !== spec.implementationId)
      at('implementationId', node)('IMPLEMENTATION_CHANGED', 'The installed implementation differs from the pinned one');
    if (spec.kind === 'external') external.set(node.id, node.name);
  }
  // Even an error port, a disabled pass-through or a control-only edge can
  // change which operation is issued. Only terminal external calls are allowed.
  for (const edge of workflow.connections) {
    const from = external.get(edge.from.node);
    if (from !== undefined) issues.push({
      severity: 'error', code: 'EXTERNAL_RESULT', connectionId: edge.id, nodeId: edge.to.node, path: 'connections',
      message: `External result from "${from}" feeds ${edge.to.node}. Capture it as a new event before continuing`,
    });
  }
  // Engine lookups resolve a name first, then fall back to a node ID.
  const names = new Set(external.values());
  const nodeNames = new Set(workflow.nodes.map(node => node.name));
  for (const id of external.keys()) if (!nodeNames.has(id)) names.add(id);
  for (const node of workflow.nodes) {
    if (node.disabled) continue;
    const type = registry?.get(node.type, node.typeVersion);
    // Match ctx.param: a schema default replaces an absent top-level value.
    const params = { ...node.parameters };
    for (const field of type?.parameters ?? [])
      if (params[field.name] === undefined && field.default !== undefined) params[field.name] = field.default;
    function scan(value: unknown, path: string) {
      if (typeof value === 'string' && value.startsWith('=')) {
        try {
          for (const part of compileTemplate(value).segments)
            if (part.type === 'expression') inspectExpression(parseExpressionSource(part.value), names, at(path, node));
        } catch {
          at(path, node)('INVALID_EXPRESSION', 'Cannot check this expression');
        }
      } else if (value && typeof value === 'object') {
        for (const [key, nested] of Object.entries(value))
          scan(nested, Array.isArray(value) ? path + '[' + key + ']' : path + '.' + key);
      }
    }
    for (const [key, value] of Object.entries(params)) {
      if (!type?.parameters.some(field => field.name === key && field.literal)) scan(value, 'parameters.' + key);
    }
  }
  return issues;
}
