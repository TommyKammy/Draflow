/**
 * @draflow/host-conformance — conformance kit and minimal test host (H1a-05).
 *
 * Checks a host against the approval record contract (proposal v0.3, chapter 7) and
 * the business update contract (chapter 9), using synthetic data only. Private: it
 * is not published, and the test host is not a reference implementation for
 * business use. See docs/adr/0003-approval-binding.md.
 */

/** Contracts the kit will check, in the order H1a-05 adds them. */
export const CONFORMANCE_CONTRACTS = ['approval-record', 'business-update'] as const;
