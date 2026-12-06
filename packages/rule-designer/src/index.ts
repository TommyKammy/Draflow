/**
 * @draflow/rule-designer — the Rule Designer and Simulator (R1c, ADR 0006).
 *
 * - The document model (R1c-01): a draft holds a definition the host loaded; edits are
 *   JSON-Pointer-addressed operations that change only the part they name, and every result
 *   is checked with the same headless check as `@draflow/rules`. Pure: no DOM, IO or clock.
 * - The condition builder (R1c-02): `<draflow-rule-designer>`, registered by
 *   `defineRuleDesigner()` or by importing `@draflow/rule-designer/define`. Importing this
 *   entry defines nothing, so it runs in Node.
 * - Decision tables and outputs (R1c-03): rows, hit policy and the default output, and one
 *   output editor, by the output schema, for a rule's `then`, a row's `then` and the default.
 * - The Simulator (R1c-04): a sample input made from the input schema, the draft's result with
 *   the value trace, the hit row, saved tests run against the draft, and a sample saved as a
 *   test case. The sample and the trace stay on screen; a saved case has no trace (R-12).
 * - The management views (R1c-05): the host's published revisions, the changes between two of
 *   them or one and the draft, and the checks before publishing; publishing is the host's.
 * See docs/rules-r1c-plan.md and docs/rule-designer.md.
 */
export { openDraft } from './draft.js';
export type { Draft, DraftKind, DraftOptions, DraftStatus } from './draft.js';
export { applyEdit } from './edits.js';
export type { Edit, EditRefusal, EditResult, GroupKind } from './edits.js';
export { operatorsFor } from './operators.js';
export { formatPointer, parsePointer } from './pointer.js';
export { defineRuleDesigner } from './element/designer.js';
export type { FieldLabel, FieldLabels, RevisionLoader, RuleChangeDetail, RuleDesignerElement, RulePublishDetail, RuleTestsChangeDetail } from './element/designer.js';
export { changesBetween, checkDraft, loadedRevision, nextRevision, revisionList } from './manage.js';
export type { LoadedRevision, RevisionEntry } from './manage.js';
export { canAddCase, expectationOf, inputOf, runTests, sampleFor, sampleFromInput, simulate, withCase } from './simulate.js';
export type { Sample, SampleValue, SimulationResult } from './simulate.js';
export { asLeaf, fieldsOf, operatorChoices, parseScalar, withField, withOperator } from './leaf.js';
export type { Fields, ParseFailure, Parsed } from './leaf.js';
