import { describe, expect, it } from 'vitest';
import { createAutomationCatalog, type AutomationCatalog, type AutomationDefinition } from '../src/index.js';

const rule = { id: 'pending', revision: 2, contentDigest: 'sha256:pending-2' };
const workflow = { id: 'send', revision: 3 };
const key = { id: 'record', label: '対象', type: 'string', required: true } as const;
const choices = [{ label: '案内', value: 'reminder' }, { label: '返信', value: 'reply' }];
const host = {
  events: [
    { id: 'entered', label: '確認待ち', rules: [rule], fields: [
      key,
      { id: 'category', label: '種類', type: 'string', required: true, choices: choices.slice(0, 1) },
      { id: 'note', label: '備考', type: 'string', required: false },
      { id: 'count', label: '回数', type: 'number', required: true },
    ] },
    { id: 'answered', label: '返信あり', fields: [key] },
  ],
  operations: [{ id: 'notify', label: '通知', workflows: [workflow], arguments: [
    key,
    { id: 'template', label: 'ひな型', type: 'string', required: true, choices },
    { id: 'urgent', label: '至急', type: 'boolean', required: false },
    { id: 'index', label: '番号', type: 'number', required: false },
  ] }],
} satisfies AutomationCatalog;

const draft = {
  schema: 'draflow.automation', schemaVersion: 1, id: 'follow-up', revision: 4,
  event: 'entered', condition: rule,
  wait: { afterMs: 3600000, key: 'record', cancel: { event: 'answered', key: 'record' }, recheck: rule },
  operation: 'notify', arguments: {
    record: { field: 'record' }, template: { field: 'category' }, urgent: { value: false }, index: { value: 0 },
  },
  workflow,
} satisfies AutomationDefinition;
const catalog = createAutomationCatalog(host);

describe('automation catalog', () => {
  it('exposes labels and accepts the same pinned document through the editor and JSON import', () => {
    expect(catalog.events).toEqual(host.events);
    expect(catalog.operations).toEqual(host.operations);
    expect(catalog.check(draft)).toEqual({ ok: true, issues: [] });
    expect(catalog.check(JSON.parse(JSON.stringify(draft)))).toEqual({ ok: true, issues: [] });
    const { condition, wait, workflow, ...immediate } = draft;
    expect(catalog.check({ ...immediate, arguments: { record: { value: '' }, template: { value: 'reply' } } }).ok).toBe(true);
  });

  it('checks current host permissions independently of the editor and stored results', () => {
    const current = structuredClone(host);
    const editor = createAutomationCatalog(current);
    const template = current.operations[0]!.arguments.find(arg => arg.id === 'template');
    if (!template || !('choices' in template)) throw new Error('Missing template choices');
    template.choices.shift();
    expect(editor.check(draft).ok).toBe(true);
    expect(createAutomationCatalog(current).check(draft).issues).toEqual([
      { path: '/arguments/template/field', reason: 'choice_mismatch' },
    ]);
    current.operations.length = 0;
    expect(createAutomationCatalog(current).check(draft).issues).toContainEqual({
      path: '/operation', reason: 'unknown_operation',
    });
  });

  it('rejects ambiguous or invalid host registrations', () => {
    const register = (field: object) => createAutomationCatalog({
      ...host, events: [{ id: 'event', label: 'Event', fields: [{ ...key, ...field }] }],
    });
    expect(() => createAutomationCatalog({ ...host, events: [...host.events, host.events[0]!] })).toThrow();
    expect(() => register({ id: '__proto__' })).toThrow();
    expect(() => register({ choices: [{ label: 'wrong type', value: 1 }] })).toThrow();
    expect(() => register({ choices: [...choices, choices[0]] })).toThrow();
    expect(() => register({ required: 'false' })).toThrow();
  });

  it('allows unrestricted booleans only when every possible value is permitted', () => {
    const check = (values: boolean[]) => createAutomationCatalog({
      events: [{ id: 'opened', label: '開始', fields: [{ ...key, type: 'boolean' }] }],
      operations: [{ id: 'notify', label: '通知', arguments: [{
        ...key, type: 'boolean', choices: values.map(value => ({ value, label: String(value) })),
      }] }],
    }).check({
      schema: 'draflow.automation', schemaVersion: 1, id: 'flag', revision: 1,
      event: 'opened', operation: 'notify', arguments: { record: { field: 'record' } },
    });
    expect(check([true, false]).ok).toBe(true);
    expect(check([false]).issues).toEqual([{ path: '/arguments/record/field', reason: 'choice_mismatch' }]);
  });

  it('requires nonempty wait keys and at least one possible cancellation match', () => {
    const subject = (values: string[]) => ({
      ...key, choices: values.map(value => ({ value, label: value })),
    });
    const check = (start: string[], cancel: string[]) => createAutomationCatalog({
      ...host,
      events: [
        { ...host.events[0]!, fields: [subject(start), ...host.events[0]!.fields.slice(1)] },
        { ...host.events[1]!, fields: [subject(cancel)] },
      ],
    }).check({ ...draft, arguments: { ...draft.arguments, record: { value: 'A' } } });
    expect(check(['A', 'B'], ['B', 'C']).ok).toBe(true);
    expect(check(['A'], ['B']).issues).toEqual([{ path: '/wait/cancel/key', reason: 'choice_mismatch' }]);
    expect(check([], ['A']).issues).toContainEqual({ path: '/wait/key', reason: 'choice_mismatch' });
    expect(check(['A'], []).issues).toContainEqual({ path: '/wait/cancel/key', reason: 'choice_mismatch' });
  });

  it('rejects selected events with impossible required fields even when not mapped', () => {
    const check = (required: boolean) => createAutomationCatalog({
      ...host, events: host.events.map(event => ({
        ...event, fields: [...event.fields, { ...key, id: 'unused', required, choices: [] }],
      })),
    }).check(draft);
    expect(check(false).ok).toBe(true);
    expect(check(true).issues).toEqual([
      { path: '/event', reason: 'choice_mismatch' },
      { path: '/wait/cancel/event', reason: 'choice_mismatch' },
    ]);
  });

  it('checks the Rules document ID grammar separately from workflow IDs', () => {
    const invalid = { ...rule, id: 'wrong/id' };
    expect(() => createAutomationCatalog({
      ...host, events: [{ ...host.events[0]!, rules: [invalid] }],
    })).toThrow(/Rule ID/);
    const flow = { ...workflow, id: 'host/flow' };
    const allowed = createAutomationCatalog({
      ...host, operations: [{ ...host.operations[0]!, workflows: [flow] }],
    });
    expect(allowed.check({ ...draft, workflow: flow }).ok).toBe(true);
  });

  it('reuses choice sets for large field mappings and intersecting cancellation keys', () => {
    const values = Array.from({ length: 10000 }, (_, i) => ({ label: String(i), value: String(i) }));
    const subject = { ...key, choices: values };
    const large = createAutomationCatalog({
      events: [
        { ...host.events[0]!, fields: [subject, ...host.events[0]!.fields.slice(1)] },
        { ...host.events[1]!, fields: [{ ...key, choices: values.slice(-1) }] },
      ],
      operations: [{ ...host.operations[0]!, arguments: [subject, ...host.operations[0]!.arguments.slice(1)] }],
    });
    expect(large.check(draft).ok).toBe(true);
    const args = { ...draft.arguments, record: { value: '10000' } };
    expect(large.check({ ...draft, arguments: args }).issues).toEqual([
      { path: '/arguments/record/value', reason: 'choice_mismatch' },
    ]);
  });

  it.each([
    [{ event: 'unknown' }, '/event', 'unknown_event'],
    [{ operation: 'delete' }, '/operation', 'unknown_operation'],
    [{ condition: { ...rule, contentDigest: 'changed' } }, '/condition', 'unknown_rule'],
    [{ workflow: { ...workflow, revision: 4 } }, '/workflow', 'unknown_workflow'],
    [{ wait: { ...draft.wait, recheck: { ...rule, revision: 1 } } }, '/wait/recheck', 'unknown_rule'],
    [{ wait: { ...draft.wait, afterMs: -1 } }, '/wait/afterMs', 'invalid_value'],
    [{ wait: { ...draft.wait, afterMs: Number.MAX_SAFE_INTEGER } }, '/wait/afterMs', 'invalid_value'],
    [{ id: 'a'.repeat(4097) }, '/id', 'invalid_value'],
    [{ id: 'broken\ud800' }, '/id', 'invalid_value'],
    [{ wait: { ...draft.wait, key: 'note' } }, '/wait/key', 'optional_field'],
    [{ wait: { ...draft.wait, key: 'count' } }, '/wait/key', 'invalid_type'],
    [{ wait: { ...draft.wait, cancel: { event: 'other', key: 'record' } } }, '/wait/cancel/event', 'unknown_event'],
    [{ wait: { ...draft.wait, cancel: { event: 'answered', key: 'category' } } }, '/wait/cancel/key', 'unknown_field'],
    [{ wait: { ...draft.wait, cancel: { ...draft.wait.cancel, condition: rule } } }, '/wait/cancel/condition', 'unknown_rule'],
    [{ schemaVersion: 2 }, '/schemaVersion', 'invalid_value'],
    [{ revision: 1.2 }, '/revision', 'invalid_value'],
    [{ arguments: {} }, '/arguments/record', 'required'],
    [{ arguments: null }, '/arguments', 'invalid_type'],
    [{ 'hidden/op~': {} }, '/hidden~1op~0', 'unknown_property'],
  ] as const)('rejects invalid document at %j', (patch, path, reason) => {
    expect(catalog.check({ ...draft, ...patch }).issues).toContainEqual({ path, reason });
  });

  it.each([
    [{ field: 'missing' }, '/field', 'unknown_field'],
    [{ field: 'count' }, '/field', 'invalid_type'],
    [{ field: 'note' }, '/field', 'optional_field'],
    [{ field: 'record' }, '/field', 'choice_mismatch'],
    [{ value: 'deleted' }, '/value', 'choice_mismatch'],
    [{ value: 1 }, '/value', 'invalid_type'],
    [{ value: 'reply', field: 'category' }, '', 'invalid_binding'],
    [{}, '', 'invalid_binding'],
  ] as const)('checks each binding %j', (template, suffix, reason) => {
    const result = catalog.check({ ...draft, arguments: { ...draft.arguments, template } });
    expect(result.issues).toContainEqual({ path: '/arguments/template' + suffix, reason });
  });

  it('checks Unicode and the smallest possible resolved command before publication', () => {
    const check = (value: string) => catalog.check({ ...draft, arguments: { ...draft.arguments, record: { value } } });
    expect(check('🗓')).toEqual({ ok: true, issues: [] });
    expect(check('\ud800').issues).toEqual([{ path: '/arguments/record/value', reason: 'invalid_value' }]);
    // Fixed literals alone fit, but the required category reference also needs its key and quotes.
    const base = JSON.stringify({ record: '', template: '', urgent: false, index: 0 }).length;
    expect(check('a'.repeat(4096 - base + 1)).issues).toEqual([{ path: '/arguments', reason: 'command_too_large' }]);
  });

  it('rejects wait keys whose only common choice is blank', () => {
    const restricted = createAutomationCatalog({ ...host, events: host.events.map(event => ({
      ...event, fields: event.fields.map(field => field.id === 'record'
        ? { ...field, choices: [{ value: ' ', label: 'Blank' }, { value: event.id, label: 'Other' }] }
        : field),
    })) });
    expect(restricted.check(draft).issues).toContainEqual({ path: '/wait/cancel/key', reason: 'choice_mismatch' });
  });

  it('rejects non-finite numbers, unknown arguments and fixed inputs exceeding the command budget', () => {
    const args = { ...draft.arguments, record: { value: 'あ'.repeat(1400) }, index: { value: Infinity }, other: {} };
    expect(catalog.check({ ...draft, arguments: args }).issues).toEqual([
      { path: '/arguments/index/value', reason: 'invalid_type' },
      { path: '/arguments/other', reason: 'unknown_argument' },
      { path: '/arguments', reason: 'command_too_large' },
    ]);
  });

  it('does not invoke getters or trust inherited or unknown properties', () => {
    const raw = { ...draft, get condition(): never { throw Error('getter called'); } };
    expect(catalog.check(raw).issues).toContainEqual({ path: '/condition', reason: 'invalid_type' });
    expect(catalog.check(Object.create(draft)).ok).toBe(false);
    expect(catalog.check({ ...draft, ...JSON.parse('{"__proto__":{}}') }).ok).toBe(false);
    expect(catalog.check(null).ok).toBe(false);
  });
});
