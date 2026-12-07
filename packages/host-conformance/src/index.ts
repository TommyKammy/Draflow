/**
 * @draflow/host-conformance — conformance kit and minimal test host (H1a-05, H1b, I1a-04, I1b-02, R2-07, H2, C1-06).
 *
 * Checks a host against the approval record contract (proposal v0.3, chapter 7), the
 * business update contract (chapter 9, with the Phase 8.3 receipt contract), and what
 * I1a needs from a host: workflow delivery and business commands run for Draflow
 * (docs/i1a-plan.md, section 6), the agent's change set of I1b (docs/i1b-plan.md), and
 * rule publication of R2 (docs/rules-r2-plan.md, R2-07), and the send-back,
 * reassignment and delegation of H2 (docs/h2-plan.md), and what C1-06 adds (docs/c1-plan.md,
 * D-C1-3): a write at a point the kit picks (S-03), an editor who cannot publish (X-06) and
 * an approval used for another purpose (H-A03), using synthetic data only. A host
 * implements `ConformanceHost` over its own application layer and runs `conformanceCases`
 * against it. It is not published to npm:
 * hosts vendor its tarball (`pnpm package:check --out`), which has no runtime dependencies
 * (I1a-05). The test host is not a reference implementation for business use.
 * See docs/adr/0003-approval-binding.md and docs/h1a-plan.md.
 */

import { approvalCases } from './approval-cases.js';
import { businessCases } from './business-cases.js';
import { changeSetCases } from './change-set-cases.js';
import { commandCases } from './command-cases.js';
import { delegationCases } from './delegation-cases.js';
import { deliveryCases } from './delivery-cases.js';
import { multiApprovalCases } from './multi-approval-cases.js';
import { reassignmentCases } from './reassignment-cases.js';
import { rulePublicationCases } from './rule-publication-cases.js';
import { sendBackCases } from './send-back-cases.js';
import type { ConformanceCase } from './kit.js';

/**
 * Every case: approval records, several approvers (H1b), business updates, what I1a adds
 * (I1a-04): workflow delivery and the business commands Draflow runs, then the agent's
 * change set of I1b (I1b-02), rule publication (R2-07), the send-back (H2-02), reassignment (H2-03) and delegation (H2-04) of H2,
 * and the purpose, race and editor cases of kit 0.6.0 (C1-06), each within its contract's group.
 */
export const conformanceCases: readonly ConformanceCase[] = [
  ...approvalCases,
  ...multiApprovalCases,
  ...businessCases,
  ...deliveryCases,
  ...commandCases,
  ...changeSetCases,
  ...rulePublicationCases,
  ...sendBackCases,
  ...reassignmentCases,
  ...delegationCases,
];

export { approvalCases, businessCases, changeSetCases, commandCases, delegationCases, deliveryCases, multiApprovalCases, reassignmentCases, rulePublicationCases, sendBackCases };
export { kitRule, kitTable } from './rule-publication-cases.js';
export {
  CONFORMANCE_CONTRACTS,
  approvedChangeSet,
  approvedRequest,
  canonicalDigest,
  createRequest,
  keyFor,
  MAX_CHANGE_SET_SIZE,
  pendingChangeSet,
  pendingRequest,
  RACE_STOP_MS,
  RACE_WRITE_MS,
  raced,
  REFERENCE_OPERATIONS,
  runConformance,
  unsupported,
} from './kit.js';
export type { ConformanceCase, ConformanceContract, ConformanceResult } from './kit.js';
export { createTestHost, TEST_HOST_APPROVAL_MS } from './test-host.js';
export type { PublicationChecker, TestHostOptions } from './test-host.js';
export type * from './approval.js';
export type * from './contract.js';
