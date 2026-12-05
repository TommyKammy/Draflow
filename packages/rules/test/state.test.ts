/// <reference types="node" />
/**
 * S1a: state machine definitions (S-01) and transition planning with Rule guards (S-04),
 * on the due-date change request of the extension proposal (13.2).
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { DecisionIssue } from '../src/index.js';
import {
  type DomainSnapshot,
  planTransition,
  type ResolvedStateDefinition,
  type StateEvent,
  validateStateDefinition,
} from '../src/state/index.js';

type Json = Record<string, unknown>;

// Parsed fresh for every use, so no test can change another's copy.
function fixture(): { definition: Json; contentDigest: string; guards: Json[] } {
  return JSON.parse(readFileSync(new URL('./fixtures/due-change-state.json', import.meta.url), 'utf8'));
}

function resolved(change: (parts: ReturnType<typeof fixture>) => void = () => {}): ResolvedStateDefinition {
  const parts = fixture();
  change(parts);
  return { definition: parts.definition, contentDigest: parts.contentDigest, guards: parts.guards } as unknown as ResolvedStateDefinition;
}

function definitionWith(overrides: Json): ResolvedStateDefinition {
  return resolved((parts) => Object.assign(parts.definition, overrides));
}

function issuesOf(state: ResolvedStateDefinition, options?: Parameters<typeof validateStateDefinition>[1]): DecisionIssue[] {
  const result = validateStateDefinition(state, options);
  if (result.ok) throw new Error('expected issues');
  return result.issues;
}

const matching = { dueOnUnchanged: true, contentVersionMatches: true };

function plan(state: string, type: string, facts: Json = matching, definition = resolved()) {
  return planTransition(definition, { state, recordVersion: 7, facts } as DomainSnapshot, { type });
}

describe('state definitions (S-01)', () => {
  it('accept the due-date change request', () => {
    expect(validateStateDefinition(resolved())).toEqual({ ok: true, warnings: [] });
  });

  it('accept cycles and self-transitions', () => {
    const state = resolved((parts) => {
      Object.assign(parts.definition, {
        initial: 'Draft',
        states: [{ id: 'Draft' }, { id: 'Review' }, { id: 'Done', terminal: true }],
        transitions: [
          { from: 'Draft', event: 'edit', to: 'Draft' },
          { from: 'Draft', event: 'submit', to: 'Review' },
          { from: 'Review', event: 'reopen', to: 'Draft' },
          { from: 'Review', event: 'close', to: 'Done' },
        ],
      });
      parts.guards = [];
    });
    expect(validateStateDefinition(state)).toEqual({ ok: true, warnings: [] });
  });

  it('warn about states no transition reaches, without failing', () => {
    const state = resolved((parts) => (parts.definition['states'] as Json[]).push({ id: 'Archived', terminal: true }));
    expect(validateStateDefinition(state)).toEqual({ ok: true, warnings: [{ reason: 'unreachable_state', path: '/states/7' }] });
  });

  it('reject an event that two transitions leave the same state on', () => {
    const state = resolved((parts) =>
      (parts.definition['transitions'] as Json[]).push({ from: 'Approved', event: 'apply', to: 'Stale' }),
    );
    expect(issuesOf(state)).toEqual([{ code: 'invalid_definition', reason: 'ambiguous_transition', path: '/transitions/7/event' }]);
  });

  it('reject duplicate, unknown and terminal states in the places they matter', () => {
    const state = resolved((parts) => {
      const states = parts.definition['states'] as Json[];
      states.push({ id: 'Approved' });
      const transitions = parts.definition['transitions'] as Json[];
      transitions.push({ from: 'Applied', event: 'reopen', to: 'Requested' });
      transitions.push({ from: 'Approved', event: 'archive', to: 'Archived' });
    });
    expect(issuesOf(state)).toEqual([
      { code: 'invalid_definition', reason: 'duplicate_id', path: '/states/7/id' },
      { code: 'invalid_definition', reason: 'transition_from_terminal', path: '/transitions/7/from' },
      { code: 'invalid_definition', reason: 'unknown_state', path: '/transitions/8/to' },
    ]);
    expect(issuesOf(definitionWith({ initial: 'Draft' }))).toEqual([
      { code: 'invalid_definition', reason: 'unknown_state', path: '/initial' },
    ]);
    expect(issuesOf(definitionWith({ initial: 'Applied' }))).toEqual([
      { code: 'invalid_definition', reason: 'initial_terminal', path: '/initial' },
    ]);
    expect(issuesOf(definitionWith({ states: [] }))[0]).toEqual({ code: 'invalid_definition', reason: 'no_states', path: '/states' });
  });

  it('reject a guard that is missing, unused, given twice or not a valid rule', () => {
    const missing = resolved((parts) => parts.guards.pop());
    expect(issuesOf(missing)).toEqual([{ code: 'invalid_definition', reason: 'missing_guard', path: '/transitions/6/guard' }]);

    const unused = resolved((parts) => (parts.definition['transitions'] as Json[]).pop());
    expect(issuesOf(unused)).toEqual([{ code: 'invalid_definition', reason: 'unused_guard', guard: 1 }]);

    const twice = resolved((parts) => parts.guards.push(fixture().guards[0]!));
    expect(issuesOf(twice)).toEqual([{ code: 'invalid_definition', reason: 'duplicate_guard', guard: 2 }]);

    // The guard of a transition no record may ever take is still checked.
    const broken = resolved((parts) => {
      const rule = parts.guards[1]!['definition'] as Json;
      rule['when'] = { all: [] };
    });
    expect(issuesOf(broken)).toEqual([{ code: 'invalid_definition', reason: 'empty_group', path: '/when/all', guard: 1 }]);

    const otherRevision = resolved((parts) => {
      ((parts.definition['transitions'] as Json[])[5]!['guard'] as Json)['revision'] = 2;
    });
    expect(issuesOf(otherRevision)).toEqual([
      { code: 'invalid_definition', reason: 'unused_guard', guard: 0 },
      { code: 'invalid_definition', reason: 'missing_guard', path: '/transitions/5/guard' },
    ]);
  });

  it('reject other documents, versions and properties', () => {
    expect(issuesOf(definitionWith({ schema: 'draflow.rule' }))).toEqual([
      { code: 'invalid_definition', reason: 'not_a_state_machine', path: '/schema' },
    ]);
    expect(issuesOf(definitionWith({ schemaVersion: 2 }))).toEqual([
      { code: 'unsupported_version', reason: 'unsupported_schema_version', path: '/schemaVersion' },
    ]);
    expect(issuesOf(definitionWith({ semanticsVersion: 'hierarchical/1' }))).toEqual([
      { code: 'unsupported_version', reason: 'unsupported_semantics', path: '/semanticsVersion' },
    ]);
    expect(issuesOf(definitionWith({ final: ['Applied'], revision: 0 }))).toEqual([
      { code: 'invalid_definition', reason: 'unknown_property', path: '/final' },
      { code: 'invalid_definition', reason: 'invalid_revision', path: '/revision' },
    ]);
    const bad = resolved((parts) => {
      (parts.definition['transitions'] as Json[])[0] = { from: 'Requested', event: 'approve now', to: 'Approved', guard: { id: 'x' } };
    });
    expect(issuesOf(bad)).toEqual([
      { code: 'invalid_definition', reason: 'invalid_id', path: '/transitions/0/event' },
      { code: 'invalid_definition', reason: 'missing_property', path: '/transitions/0/guard/revision' },
    ]);
  });

  it('enforce host limits a definition cannot raise', () => {
    expect(issuesOf(resolved(), { stateLimits: { maxStates: 6 } })).toEqual([
      { code: 'limit_exceeded', reason: 'too_many_states', path: '/states' },
    ]);
    expect(issuesOf(resolved(), { stateLimits: { maxTransitions: 6 } })).toEqual([
      { code: 'limit_exceeded', reason: 'too_many_transitions', path: '/transitions' },
    ]);
    // More guards than transitions cannot be valid; none of them is read or checked.
    let read = 0;
    const many = resolved((parts) => {
      const guard = parts.guards[0]!;
      parts.guards = Array.from({ length: 2000 }, () => guard);
    });
    Object.defineProperty(many.guards, 0, { get: () => (read++, {}) });
    expect(issuesOf(many)).toEqual([{ code: 'limit_exceeded', reason: 'too_many_guards' }]);
    expect(read).toBe(0);
    expect(issuesOf(resolved(), { stateLimits: { maxDefinitionBytes: 100 } })).toEqual([
      { code: 'limit_exceeded', reason: 'too_large', path: '' },
    ]);
    expect(issuesOf(resolved(), { stateLimits: { maxStates: 0 } })).toEqual([{ code: 'invalid_input', reason: 'invalid_options' }]);
  });
});

describe('planTransition', () => {
  it('plans each transition of the due-date change request', () => {
    const rows: [string, string, string][] = [
      ['Requested', 'approve', 'Approved'],
      ['Requested', 'reject', 'Rejected'],
      ['Requested', 'expire', 'Expired'],
      ['Requested', 'cancel', 'Canceled'],
      ['Approved', 'cancel', 'Canceled'],
      ['Approved', 'apply', 'Applied'],
      ['Approved', 'markStale', 'Stale'],
    ];
    for (const [from, event, to] of rows) {
      const facts = event === 'markStale' ? { dueOnUnchanged: false } : matching;
      const decision = plan(from, event, facts);
      expect(decision, `${from} ${event}`).toMatchObject({ status: 'planned', from, to, event, expectedRecordVersion: 7 });
    }
  });

  it('records what the plan was made with', () => {
    expect(plan('Approved', 'apply')).toEqual({
      status: 'planned',
      from: 'Approved',
      to: 'Applied',
      event: 'apply',
      expectedRecordVersion: 7,
      evidence: {
        definition: { id: 'due-change.request', revision: 1, contentDigest: 'sha256:due-change-request-1' },
        semanticsVersion: 'flat/1',
        event: 'apply',
        transition: '/transitions/5',
        guard: {
          evidence: {
            definition: { id: 'due-change.apply-guard', revision: 1, contentDigest: 'sha256:due-change-apply-guard-1' },
            semanticsVersion: 'strict/1',
            inputSchema: { id: 'due-change.apply-facts', revision: 1 },
            dependencies: [],
          },
          trace: {
            conditions: [
              { path: '/when', op: 'all', result: 'true' },
              { path: '/when/all/0', op: 'eq', field: 'dueOnUnchanged', result: 'true' },
              { path: '/when/all/1', op: 'eq', field: 'contentVersionMatches', result: 'true' },
            ],
          },
        },
      },
    });
  });

  it('does not allow a transition whose guard does not match (S-04)', () => {
    const decision = plan('Approved', 'apply', { dueOnUnchanged: false, contentVersionMatches: true });
    expect(decision).toMatchObject({ status: 'notAllowed', reason: 'guardNotMatched', from: 'Approved', event: 'apply' });
    expect(decision).not.toHaveProperty('to');
    expect(decision).not.toHaveProperty('expectedRecordVersion');
    // No other transition is tried: the stale one needs its own event.
    expect(plan('Approved', 'markStale', matching)).toMatchObject({ status: 'notAllowed', reason: 'guardNotMatched' });
  });

  it('does not allow an event the state has no transition for', () => {
    expect(plan('Approved', 'approve')).toMatchObject({ status: 'notAllowed', reason: 'noTransition', from: 'Approved' });
    const terminal = plan('Applied', 'cancel');
    expect(terminal).toMatchObject({ status: 'notAllowed', reason: 'noTransition', from: 'Applied', event: 'cancel' });
    expect(terminal.status === 'notAllowed' && terminal.evidence).not.toHaveProperty('transition');
  });

  it('reports a guard it cannot decide as invalid, never as not allowed (S-04)', () => {
    expect(plan('Approved', 'apply', { dueOnUnchanged: true })).toEqual({
      status: 'invalid',
      issues: [{ code: 'invalid_input', reason: 'missing_required', field: 'contentVersionMatches', guard: 0 }],
    });
    expect(plan('Approved', 'markStale', { dueOnUnchanged: 'no' })).toEqual({
      status: 'invalid',
      issues: [{ code: 'invalid_input', reason: 'type_mismatch', field: 'dueOnUnchanged', guard: 1 }],
    });
  });

  it('gives each guard only the facts its schema declares', () => {
    expect(plan('Approved', 'markStale', { dueOnUnchanged: false, contentVersionMatches: true, unrelated: 'x' })).toMatchObject({
      status: 'planned',
      to: 'Stale',
    });
  });

  it('ignores a guard rule\'s output', () => {
    const state = resolved((parts) => {
      const rule = parts.guards[0]!['definition'] as Json;
      rule['outputSchema'] = { id: 'due-change.apply-note', revision: 1, type: 'boolean' };
      rule['then'] = false;
    });
    expect(plan('Approved', 'apply', matching, state)).toMatchObject({ status: 'planned', to: 'Applied' });
  });

  it('checks the whole definition before planning, so a broken guard elsewhere stops every plan', () => {
    const state = resolved((parts) => {
      ((parts.guards[1]!['definition'] as Json)['when'] as Json)['all'] = [];
    });
    expect(plan('Requested', 'approve', matching, state)).toEqual({
      status: 'invalid',
      issues: [{ code: 'invalid_definition', reason: 'empty_group', path: '/when/all', guard: 1 }],
    });
  });

  it('rejects snapshots and events the definition does not know', () => {
    expect(plan('Draft', 'approve')).toEqual({
      status: 'invalid',
      issues: [{ code: 'invalid_input', reason: 'unknown_state', path: '/snapshot/state' }],
    });
    expect(plan('Requested', 'withdraw')).toEqual({
      status: 'invalid',
      issues: [{ code: 'invalid_input', reason: 'unknown_event', path: '/event/type' }],
    });
    const decision = planTransition(resolved(), { state: 'Requested', recordVersion: -1, extra: 1 } as unknown as DomainSnapshot, {
      type: 'approve',
      payload: {},
    } as unknown as StateEvent);
    expect(decision).toEqual({
      status: 'invalid',
      issues: [
        { code: 'invalid_input', reason: 'unknown_property', path: '/snapshot/extra' },
        { code: 'invalid_input', reason: 'invalid_type', path: '/snapshot/recordVersion' },
        { code: 'invalid_input', reason: 'unknown_property', path: '/event/payload' },
      ],
    });
  });

  it('honours trace options and leaves its arguments unchanged', () => {
    const state = resolved();
    const snapshot = { state: 'Approved', recordVersion: 3, facts: { ...matching } };
    const event = { type: 'apply' };
    const before = JSON.stringify([state, snapshot, event]);
    const decision = planTransition(state, snapshot, event, { trace: 'none' });
    expect(decision.status === 'planned' && decision.evidence.guard).not.toHaveProperty('trace');
    expect(JSON.stringify([state, snapshot, event])).toBe(before);
    expect(planTransition(state, snapshot, event, { trace: 'all' as never })).toEqual({
      status: 'invalid',
      issues: [{ code: 'invalid_input', reason: 'invalid_options' }],
    });
  });

  it('never runs a getter or throws', () => {
    let read = false;
    const snapshot = { state: 'Approved', recordVersion: 1 };
    Object.defineProperty(snapshot, 'facts', { enumerable: true, get: () => ((read = true), matching) });
    expect(planTransition(resolved(), snapshot, { type: 'apply' }).status).toBe('invalid');
    expect(read).toBe(false);
    // A getter on a guard entry could change the definition after it was checked.
    const state = resolved();
    const guard = state.guards[0];
    Object.defineProperty(state.guards, 0, {
      enumerable: true,
      get: () => {
        delete (state.definition.transitions[5] as { guard?: unknown }).guard;
        return guard;
      },
    });
    expect(planTransition(state, { state: 'Approved', recordVersion: 1, facts: { dueOnUnchanged: false, contentVersionMatches: true } }, { type: 'apply' })).toEqual({
      status: 'invalid',
      issues: [{ code: 'invalid_definition', reason: 'not_plain_data', guard: 0 }],
    });
    expect(state.definition.transitions[5]).toHaveProperty('guard');
    expect(planTransition(null as never, snapshot, { type: 'apply' })).toEqual({
      status: 'invalid',
      issues: [{ code: 'invalid_definition', reason: 'not_plain_data' }],
    });
  });
});

/**
 * I1b-05 (I1b plan D-B4): the agent's change set, a second business, written with the same
 * definition format and planned by the same function, with no change to either. A set is
 * applied only while every task is unchanged and the delegating person is active.
 */
describe('a second business: the agent change set (I1b plan D-B4)', () => {
  const changeSet = (): ResolvedStateDefinition =>
    JSON.parse(readFileSync(new URL('./fixtures/change-set-state.json', import.meta.url), 'utf8')) as ResolvedStateDefinition;
  const planSet = (state: string, type: string, facts: Json = { changedTargets: 0, requesterActive: true }) =>
    planTransition(changeSet(), { state, recordVersion: 3, facts } as DomainSnapshot, { type });

  it('is a valid state definition', () => {
    expect(validateStateDefinition(changeSet())).toEqual({ ok: true, warnings: [] });
  });

  it('plans every outcome of a set, applying it only when no task changed and the requester is active', () => {
    const rows: [string, string, Json, string][] = [
      ['Pending', 'approve', {}, 'Approved'],
      ['Pending', 'reject', {}, 'Rejected'],
      ['Pending', 'expire', {}, 'Expired'],
      ['Pending', 'cancel', {}, 'Canceled'],
      ['Approved', 'apply', { changedTargets: 0, requesterActive: true }, 'Applied'],
      ['Approved', 'refuse', { changedTargets: 1, requesterActive: true }, 'NotApplied'],
      ['Approved', 'refuse', { changedTargets: 0, requesterActive: false }, 'NotApplied'],
    ];
    for (const [from, event, facts, to] of rows) {
      expect(planSet(from, event, facts), `${from} ${event} ${JSON.stringify(facts)}`).toMatchObject({
        status: 'planned',
        from,
        to,
        event,
        expectedRecordVersion: 3,
      });
    }
  });

  it('does not apply a set one of whose tasks changed, nor refuse one that can be applied', () => {
    expect(planSet('Approved', 'apply', { changedTargets: 2, requesterActive: true })).toMatchObject({ status: 'notAllowed' });
    expect(planSet('Approved', 'apply', { changedTargets: 0, requesterActive: false })).toMatchObject({ status: 'notAllowed' });
    expect(planSet('Approved', 'refuse', { changedTargets: 0, requesterActive: true })).toMatchObject({ status: 'notAllowed' });
    expect(planSet('Applied', 'apply')).toMatchObject({ status: 'notAllowed' });
  });
});
