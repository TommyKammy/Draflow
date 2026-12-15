import { createAutomationCatalog, runAutomationTrial, type AutomationCatalog, type AutomationDefinition } from '@draflow/automation';
import { runSavedTests, type SavedTests } from '@draflow/rules/manage';
import { rules } from './automation-rules.js';

// The cases belong to the host. An old publication cannot bring back weaker expectations.
const tests: Record<string, SavedTests> = {
  pending: {
    schema: 'draflow.ruleTests', schemaVersion: 1, target: { id: 'pending' },
    cases: [
      { id: 'waiting', input: { record: 'R', pending: true }, expect: { status: 'matched' } },
      { id: 'answered', input: { record: 'R', pending: false }, expect: { status: 'notMatched' } },
    ],
  },
  answered: {
    schema: 'draflow.ruleTests', schemaVersion: 1, target: { id: 'answered' },
    cases: [{ id: 'reply', input: { record: 'R' }, expect: { status: 'matched' } }],
  },
};

export async function publicationError(definition: AutomationDefinition, catalog: AutomationCatalog, policy: string) {
  const check = createAutomationCatalog(catalog).check(definition);
  if (!check.ok) return '現在のホスト設定で、操作と参照する版を確認してください。';
  for (const ref of [definition.condition, definition.wait?.recheck, definition.wait?.cancel?.condition]) {
    if (!ref) continue;
    const rule = rules.find(r => r.definition.id === ref.id && r.definition.revision === ref.revision && r.contentDigest === ref.contentDigest);
    const cases = tests[ref.id];
    if (!rule || !cases) return '条件の版または保存テストが見つかりません。';
    const result = runSavedTests(rule, cases);
    if (!result.ok || !result.report.passed) return '条件の保存テストに失敗しました。';
  }
  // Saved happy path for each event, including the operation and its bindings.
  const fields: Record<string, string | boolean | number> = { record: 'R-14' };
  if (definition.event !== 'reply') fields.pending = true;
  if (definition.event === 'entered') Object.assign(fields, { owner: policy === 'changed' ? 8 : 'user-8', count: 1 });
  const result = await runAutomationTrial(JSON.parse(JSON.stringify({
    source: { definition, catalog, rules },
    sample: { event: definition.event, eventId: 'test', occurredAt: 0, fields },
    changes: [{ at: 0, kind: 'state', current: { entryId: 'test', fields } }],
    until: definition.wait?.afterMs ?? 0,
    mock: { operation: definition.operation, workflow: definition.workflow, result: policy === 'failed' ? 'failed' : 'succeeded' },
  })));
  if (result.status !== 'simulated') return '自動化の保存テストに失敗しました。条件と操作の設定を確認してください。';
  return undefined;
}
