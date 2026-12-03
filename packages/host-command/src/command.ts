/**
 * The host business command contract between Draflow and a host that owns business
 * records (docs/adr/0004-modes-commands-lifecycle.md §2). Draflow asks the host to run a
 * command on an operation the host issued; the host decides who runs it, checks it and
 * commits it. A command ID is fixed by the operation and the workflow step, never by a
 * run, so a resend from any run is the same command.
 */
import type { JsonObject } from '@draflow/core';

/** Node type of the host command node in workflow JSON. */
export const HOST_COMMAND_NODE_TYPE = 'draflow.hostCommand';

/** `kind` of the host-handled wait a host command node suspends on. */
export const HOST_COMMAND_WAIT_KIND = 'command';

/** Longest ID, command type or step the contract accepts, in UTF-16 code units. */
export const MAX_HOST_COMMAND_ID_LENGTH = 256;

/** Largest command input, as UTF-8 JSON. */
export const MAX_HOST_COMMAND_INPUT_BYTES = 4096;

/** Longest refusal reason Draflow keeps, in UTF-16 code units. */
export const MAX_HOST_COMMAND_REASON_LENGTH = 500;

/**
 * What a host command node asks the host to wait on: the `request` of its
 * `{ mode: 'host', kind: 'command' }` suspension, with its input already evaluated.
 */
export interface HostCommandWaitRequest {
  /** A command type the host registered, such as `apply` or `close`. */
  type: string;
  /** Names this command within the workflow. Part of the command ID. */
  step: string;
  /** Issued by the host when the business request was made. */
  operationId: string;
  input: JsonObject;
}

/** What Draflow sends to `HostCommandPort.execute`. */
export interface HostCommand {
  type: string;
  /** Derived by Draflow from the organization, operation, type and step. */
  commandId: string;
  operationId: string;
  input: JsonObject;
}

/**
 * A host's answer to a command. `succeeded` and `refused` are final and stored by the
 * host under the command ID; a resend returns the same answer. `retryable` is a
 * temporary failure: Draflow sends the same command again later.
 */
export type HostCommandOutcome =
  | { status: 'succeeded'; data: JsonObject; replayed: boolean }
  | { status: 'refused'; reason: string }
  | { status: 'retryable' };

/**
 * The host side of business commands. The port is bound to one organization, and the
 * host decides who runs each command (ADR 0004 §2): Draflow never names an actor.
 * Throwing means the outcome is unknown, which Draflow settles with the same command ID.
 */
export interface HostCommandPort {
  execute(command: HostCommand, signal: AbortSignal): Promise<HostCommandOutcome>;
  /** The stored outcome of a command, or `unknown` when the host has none. */
  result(
    ref: { type: string; commandId: string },
    signal: AbortSignal,
  ): Promise<HostCommandOutcome | { status: 'unknown' }>;
}

export type ParsedHostCommandWaitRequest =
  | { ok: true; request: HostCommandWaitRequest }
  | { ok: false; reason: string };

/** A final outcome as Draflow keeps it: `retryable` is never stored. */
export type SettledHostCommandOutcome = Exclude<HostCommandOutcome, { status: 'retryable' }>;

const REQUEST_FIELDS = ['type', 'step', 'operationId', 'input'] as const;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
}

/** Whether `value` is an ID, type or step the contract accepts: a non-empty, bounded string. */
export function isHostCommandId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_HOST_COMMAND_ID_LENGTH;
}

/** Reads an own data property, so no getter runs. */
function own(value: object, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key);
  return descriptor !== undefined && 'value' in descriptor ? descriptor.value : undefined;
}

/**
 * Copies a JSON value, refusing anything JSON would not carry as it is: non-finite
 * numbers, functions, accessors, class instances and cycles.
 */
function copyJson(value: unknown, seen: Set<object>): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('numbers must be finite');
    return value;
  }
  if (typeof value !== 'object') throw new Error(`a ${typeof value} is not JSON`);
  if (seen.has(value)) throw new Error('values must not be cyclic');
  seen.add(value);
  try {
    if (Array.isArray(value)) {
      if (Object.getPrototypeOf(value) !== Array.prototype) throw new Error('arrays must be plain');
      return Array.from({ length: value.length }, (_, index) => copyJson(own(value, String(index)), seen));
    }
    if (!isPlainObject(value)) throw new Error('objects must be plain');
    const copy: Record<string, unknown> = {};
    for (const key of Reflect.ownKeys(value)) {
      if (typeof key !== 'string') throw new Error('keys must be strings');
      const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
      if (!('value' in descriptor)) throw new Error('properties must be plain data');
      // Defined, not assigned: an own `__proto__` key (as JSON.parse makes) stays a key
      // instead of reaching the inherited setter.
      Object.defineProperty(copy, key, { value: copyJson(descriptor.value, seen), enumerable: true, writable: true, configurable: true });
    }
    return copy;
  } finally {
    seen.delete(value);
  }
}

/** UTF-8 length of a string, counted without an encoder. */
function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Checks the `request` of a host command wait: a plain object with exactly `type`,
 * `step`, `operationId` and `input`, read without running getters. The input must be a
 * plain JSON object of at most `MAX_HOST_COMMAND_INPUT_BYTES`. Returns a copy.
 */
export function parseHostCommandWaitRequest(value: unknown): ParsedHostCommandWaitRequest {
  if (!isPlainObject(value)) return { ok: false, reason: 'Host command request must be a plain object' };
  const unknown = Reflect.ownKeys(value).find((key) => typeof key !== 'string' || !(REQUEST_FIELDS as readonly string[]).includes(key));
  if (unknown !== undefined) return { ok: false, reason: `Unknown host command field "${String(unknown)}"` };
  for (const key of ['type', 'step', 'operationId'] as const) {
    if (!isHostCommandId(own(value, key)))
      return { ok: false, reason: `${key} must be a non-empty string of at most ${MAX_HOST_COMMAND_ID_LENGTH} characters` };
  }
  const rawInput = own(value, 'input');
  if (!isPlainObject(rawInput)) return { ok: false, reason: 'input must be a plain JSON object' };
  let input: JsonObject;
  try {
    input = copyJson(rawInput, new Set()) as JsonObject;
  } catch (error) {
    return { ok: false, reason: `input is not JSON: ${(error as Error).message}` };
  }
  if (utf8Length(JSON.stringify(input)) > MAX_HOST_COMMAND_INPUT_BYTES)
    return { ok: false, reason: `input exceeds ${MAX_HOST_COMMAND_INPUT_BYTES} bytes` };
  return {
    ok: true,
    request: {
      type: own(value, 'type') as string,
      step: own(value, 'step') as string,
      operationId: own(value, 'operationId') as string,
      input,
    },
  };
}

/**
 * Reads a host's answer to `execute` or `result`. Returns undefined for anything that is
 * not a well-formed outcome, which Draflow treats as an unknown outcome. A refusal
 * reason is cut to `MAX_HOST_COMMAND_REASON_LENGTH`.
 */
export function parseHostCommandOutcome(value: unknown): HostCommandOutcome | { status: 'unknown' } | undefined {
  if (!isPlainObject(value)) return undefined;
  const status = own(value, 'status');
  if (status === 'retryable' || status === 'unknown') return { status };
  if (status === 'refused') {
    const reason = own(value, 'reason');
    if (typeof reason !== 'string' || reason.length === 0) return undefined;
    return { status, reason: reason.slice(0, MAX_HOST_COMMAND_REASON_LENGTH) };
  }
  if (status === 'succeeded') {
    const data = own(value, 'data');
    const replayed = own(value, 'replayed');
    if (!isPlainObject(data) || typeof replayed !== 'boolean') return undefined;
    try {
      return { status, data: copyJson(data, new Set()) as JsonObject, replayed };
    } catch {
      return undefined;
    }
  }
  return undefined;
}
