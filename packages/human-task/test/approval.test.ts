import { describe, expect, it } from 'vitest';
import { APPROVAL_REASONS, APPROVAL_RESULTS, MAX_APPROVAL_ID_LENGTH, parseApprovalDecision, parseApprovalWaitRequest } from '../src/index.js';

const valid = { operationId: 'op-1', approvalStepId: 'manager', occurrence: 1, policyId: 'due-change', policyRevision: 2 };

describe('parseApprovalWaitRequest', () => {
  it('accepts the five fields and returns a copy', () => {
    const parsed = parseApprovalWaitRequest(valid);
    expect(parsed).toEqual({ ok: true, request: valid });
    if (parsed.ok) expect(parsed.request).not.toBe(valid);
  });

  it('rejects anything that is not a plain object', () => {
    for (const value of [null, 'op-1', [valid], new (class Request {})(), Object.create(null)]) {
      expect(parseApprovalWaitRequest(value)).toMatchObject({ ok: false });
    }
  });

  it('rejects unknown and missing fields', () => {
    expect(parseApprovalWaitRequest({ ...valid, approver: 'u1' })).toEqual({
      ok: false,
      reason: 'Unknown approval wait field "approver"',
    });
    expect(parseApprovalWaitRequest({ ...valid, [Symbol('x')]: 1 })).toMatchObject({ ok: false });
    const { policyId: _policy, ...missing } = valid;
    expect(parseApprovalWaitRequest(missing)).toMatchObject({ ok: false, reason: expect.stringMatching(/^policyId /) });
  });

  it('bounds IDs and requires positive safe integers', () => {
    expect(parseApprovalWaitRequest({ ...valid, operationId: 'x'.repeat(MAX_APPROVAL_ID_LENGTH) }).ok).toBe(true);
    for (const bad of [
      { operationId: '' },
      { operationId: 'x'.repeat(MAX_APPROVAL_ID_LENGTH + 1) },
      { approvalStepId: 3 },
      { occurrence: 0 },
      { occurrence: 1.5 },
      { policyRevision: Number.MAX_SAFE_INTEGER + 1 },
      { policyRevision: '2' },
    ]) {
      expect(parseApprovalWaitRequest({ ...valid, ...bad }), JSON.stringify(bad)).toMatchObject({ ok: false });
    }
  });

  it('reads fields without running getters', () => {
    let ran = false;
    const request = { ...valid };
    Object.defineProperty(request, 'operationId', {
      enumerable: true,
      get() {
        ran = true;
        return 'op-1';
      },
    });
    expect(parseApprovalWaitRequest(request)).toMatchObject({ ok: false });
    expect(ran).toBe(false);
  });
});

describe('parseApprovalDecision', () => {
  const decision = {
    requestId: 'req-1',
    operationId: 'op-1',
    approvalStepId: 'manager',
    occurrence: 1,
    result: 'approved',
    decidedAt: 1_700_000_000_000,
    recordRef: 'record-1',
  };

  it('accepts the seven fields and returns a copy', () => {
    const parsed = parseApprovalDecision(decision);
    expect(parsed).toEqual({ ok: true, decision });
    if (parsed.ok) expect(parsed.decision).not.toBe(decision);
    for (const result of APPROVAL_RESULTS) expect(parseApprovalDecision({ ...decision, result }).ok).toBe(true);
  });

  it('rejects other shapes, fields and values', () => {
    expect(parseApprovalDecision({ ...decision, answer: 'yes' })).toEqual({
      ok: false,
      reason: 'Unknown approval decision field "answer"',
    });
    for (const bad of [
      { result: 'maybe' },
      { result: undefined },
      { requestId: '' },
      { recordRef: 'x'.repeat(MAX_APPROVAL_ID_LENGTH + 1) },
      { occurrence: 0 },
      { decidedAt: -1 },
      { decidedAt: 1.5 },
      { decidedAt: '2026-12-01' },
    ]) {
      expect(parseApprovalDecision({ ...decision, ...bad }), JSON.stringify(bad)).toMatchObject({ ok: false });
    }
    expect(parseApprovalDecision([decision])).toMatchObject({ ok: false });
  });

  it('accepts a send-back reason on a rejected decision only (ADR 0003 §10)', () => {
    const returned = { ...decision, result: 'rejected', reason: 'returned' };
    const parsed = parseApprovalDecision(returned);
    expect(parsed).toEqual({ ok: true, decision: returned });
    for (const result of APPROVAL_RESULTS.filter((r) => r !== 'rejected')) {
      expect(parseApprovalDecision({ ...returned, result }), result).toEqual({
        ok: false,
        reason: 'reason returned belongs to a rejected decision',
      });
    }
    for (const reason of ['RETURNED', 'resubmit', '', 1, null, 'toString', '__proto__']) {
      expect(parseApprovalDecision({ ...returned, reason }), String(reason)).toEqual({ ok: false, reason: 'reason must be one of returned' });
    }
  });

  it('leaves no reason key on a decision without one', () => {
    const parsed = parseApprovalDecision({ ...decision, reason: undefined });
    expect(parsed).toEqual({ ok: true, decision });
    if (parsed.ok) expect(Object.hasOwn(parsed.decision, 'reason')).toBe(false);
    expect(Object.keys(APPROVAL_REASONS)).toEqual(['returned']);
  });
});
