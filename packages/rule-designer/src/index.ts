/**
 * @draflow/rule-designer — the Rule Designer and Simulator (R1c, ADR 0006).
 *
 * R1c-01: the document model. A draft holds a definition the host loaded; edits are
 * JSON-Pointer-addressed operations that change only the part they name, and every result
 * is checked with the same headless check as `@draflow/rules`. Pure: no DOM, IO or clock.
 * See docs/rules-r1c-plan.md.
 */
export { openDraft } from './draft.js';
export type { Draft, DraftKind, DraftOptions, DraftStatus } from './draft.js';
export { applyEdit } from './edits.js';
export type { Edit, EditRefusal, EditResult, GroupKind } from './edits.js';
export { operatorsFor } from './operators.js';
export { formatPointer, parsePointer } from './pointer.js';
