import { describe, expect, it } from 'vitest';
import {
  MAX_HOST_COMMAND_INPUT_BYTES,
  MAX_HOST_COMMAND_REASON_LENGTH,
  parseHostCommandOutcome,
  parseHostCommandWaitRequest,
} from '../src/index.js';

const request = { type: 'apply', step: 'apply', operationId: 'op-1', input: { note: 'a' } };

describe('parseHostCommandWaitRequest', () => {
  it('accepts exactly the four fields and returns a copy', () => {
    const input = { nested: { list: [1, 'two', null, true] } };
    const parsed = parseHostCommandWaitRequest({ ...request, input });
    expect(parsed).toEqual({ ok: true, request: { ...request, input } });
    if (parsed.ok) expect(parsed.request.input).not.toBe(input);
  });

  it('keeps an own __proto__ key as data, as JSON.parse makes it', () => {
    const input = JSON.parse('{"__proto__":{"amount":10},"note":"a"}');
    const parsed = parseHostCommandWaitRequest({ ...request, input });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(Object.getPrototypeOf(parsed.request.input)).toBe(Object.prototype);
    expect(JSON.stringify(parsed.request.input)).toBe('{"__proto__":{"amount":10},"note":"a"}');
    const again = parseHostCommandWaitRequest({ ...request, input: JSON.parse(JSON.stringify(parsed.request.input)) });
    expect(again.ok).toBe(true);
    const outcome = parseHostCommandOutcome({ status: 'succeeded', data: JSON.parse('{"__proto__":{"v":1}}'), replayed: false });
    expect(JSON.stringify(outcome)).toBe('{"status":"succeeded","data":{"__proto__":{"v":1}},"replayed":false}');
  });

  it('refuses unknown fields, bad IDs and non-object input', () => {
    const reason = (value: unknown) => {
      const parsed = parseHostCommandWaitRequest(value);
      return parsed.ok ? undefined : parsed.reason;
    };
    expect(reason({ ...request, actor: 'u1' })).toBe('Unknown host command field "actor"');
    expect(reason({ ...request, type: '' })).toMatch(/^type must be/);
    expect(reason({ ...request, step: 'x'.repeat(257) })).toMatch(/^step must be/);
    expect(reason({ ...request, operationId: 7 })).toMatch(/^operationId must be/);
    expect(reason({ ...request, input: [] })).toBe('input must be a plain JSON object');
    expect(reason([])).toBe('Host command request must be a plain object');
  });

  it('refuses input JSON would not carry, and input over the size limit', () => {
    const reason = (input: unknown) => {
      const parsed = parseHostCommandWaitRequest({ ...request, input });
      return parsed.ok ? undefined : parsed.reason;
    };
    expect(reason({ n: Number.NaN })).toMatch(/finite/);
    expect(reason({ d: new Date(0) })).toMatch(/plain/);
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(reason(cyclic)).toMatch(/cyclic/);
    expect(reason(Object.defineProperty({}, 'x', { get: () => 1, enumerable: true }))).toMatch(/plain data/);
    // Multi-byte characters count by their UTF-8 length.
    expect(reason({ text: 'é'.repeat(MAX_HOST_COMMAND_INPUT_BYTES / 2) })).toMatch(/exceeds/);
    expect(reason({ text: 'a'.repeat(MAX_HOST_COMMAND_INPUT_BYTES - 20) })).toBeUndefined();
  });
});

describe('parseHostCommandOutcome', () => {
  it('reads the final and temporary outcomes', () => {
    expect(parseHostCommandOutcome({ status: 'succeeded', data: { v: 1 }, replayed: false })).toEqual({
      status: 'succeeded',
      data: { v: 1 },
      replayed: false,
    });
    expect(parseHostCommandOutcome({ status: 'refused', reason: 'forbidden' })).toEqual({ status: 'refused', reason: 'forbidden' });
    expect(parseHostCommandOutcome({ status: 'retryable' })).toEqual({ status: 'retryable' });
    expect(parseHostCommandOutcome({ status: 'unknown' })).toEqual({ status: 'unknown' });
  });

  it('cuts a long reason and refuses malformed outcomes', () => {
    const long = parseHostCommandOutcome({ status: 'refused', reason: 'r'.repeat(900) });
    expect(long).toEqual({ status: 'refused', reason: 'r'.repeat(MAX_HOST_COMMAND_REASON_LENGTH) });
    for (const value of [
      undefined,
      { status: 'refused' },
      { status: 'refused', reason: '' },
      { status: 'succeeded', data: {} },
      { status: 'succeeded', data: [], replayed: true },
      { status: 'done' },
    ])
      expect(parseHostCommandOutcome(value), JSON.stringify(value)).toBeUndefined();
  });
});
