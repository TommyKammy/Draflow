import { describe, expect, it } from 'vitest';
import { MAX_APPROVAL_ID_LENGTH, parseApprovalWaitRequest } from '../src/index.js';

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
