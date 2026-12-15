# Draflow docs

## Analysis

- [n8n analysis](./analysis/n8n-analysis.md) — product, engine, data model, UX, port matrix
- [REA evidence](./analysis/rea-evidence.md) — shipped-editor static analysis, evidence IDs, limits
- [Screenshots](./analysis/shots/) — live n8n 2.49.6 observations

## Design

- [Draflow architecture proposal](./design/draflow-design.md) — packages, APIs, schema, engine, UI, roadmap
- [Implementation status](./implementation.md) — what exists today, tests, size, next steps
- [Rules R1a plan](./rules-r1a-plan.md) — `@draflow/rules` semantics, limits, issues, measurements
- [Automation catalog](./automation.md) — optional typed events, operations, argument checks and publication boundaries
- [Automation Editor](./automation-editor.md) — embed the no-code editor and handle draft and publication requests
- [Rules R1b plan](./rules-r1b-plan.md) — optional Rule Evaluate node, fixed references, Phase 8.4 fit
- [Rule Designer](./rule-designer.md) — hosting `<draflow-rule-designer>`: properties, the change event, editing, unreadable definitions, theme and parts
- [Rules R1c plan](./rules-r1c-plan.md) — Rule Designer / Simulator: the `@draflow/rule-designer` package, JSON round trips, unreadable definitions, the host boundary, the editor hooks, issue split
- [Acceptance matrix](./acceptance.md) — the 47 acceptance cases of proposal v0.3, each tied to the tests and CI jobs that verify it, checked by `pnpm acceptance:check`
- [Proposal v0.3 completion record](./v03-completion.md) — accepted scope, post-merge CI evidence, the six stop conditions, and when to revisit deferred work
- [C1 plan](./c1-plan.md) — PO decisions, implementation history and Prood acceptance
- [H1a plan](./h1a-plan.md) — single approval on the Draflow side: G0-03 diff table, ADR-B draft, approval port, issue split
- [H1b plan](./h1b-plan.md) — multi-approver ALL/ANY: host-owned aggregation, conformance contract changes, issue split
- [H2 plan](./h2-plan.md) — approval extensions: send-back, reassignment, delegation; what each changes, the PO decisions, kit 0.5.0, issue split
- [Prood P1 handoff](./p1-handoff.md) — what Prood implements for I1a, the conformance kit as its pass criteria, how to vendor it
- [I1a plan](./i1a-plan.md) — the due-date change flow on Prood: P1 check, gaps, delivery and command decisions, issue split
- [I1b plan](./i1b-plan.md) — reuse check with a second business: what I1a left due-change-specific, kit 0.3.0, routing, the `state` package decision
- [Rules R2 plan](./rules-r2-plan.md) — Rules Management: FIRST/UNIQUE decision tables, the digest rule, diffs, saved tests, host-owned publication, issue split
- [Prood R2-P1 handoff](./r2-p1-handoff.md) — what Prood implements to store and publish rule definitions, kit 0.4.0 `rule-publication` as its pass criteria, the tarballs to vendor
- [Prood R2-P2 follow-up](./r2-p2-prood-handoff.md) — after R2-P2: a headless publication API in Prood, the legacy digest note, and how Prood flags changes to the entries Draflow's CI imports
- [Prood H2-P1 handoff](./h2-p1-handoff.md) — what Prood implements for send-back, reassignment and delegation, kit 0.5.0's 14 cases as its pass criteria, the tarball to vendor
- [Prood C1-P1 handoff](./c1-p1-handoff.md) — what Prood implements for kit 0.6.0 (`races`, `prepareEditor`) and the approval screens of proposal 11.2, the tarball to vendor

## Decisions

- [ADR 0001: Rules package](./adr/0001-rules-package.md) — standalone package boundary and `strict/1` semantics
- [ADR 0002: Rule Evaluate node](./adr/0002-rule-node.md) — optional node package, pinned references, `errorModes` and `literal` in core
- [ADR 0003: Approval binding](./adr/0003-approval-binding.md) — approval waits bound to host approval records, the generic `host` wait, closed paths
- [ADR 0004: Modes, commands, lifecycle](./adr/0004-modes-commands-lifecycle.md) — execution modes, the host command port, effect keys across runs, cancel, ledger upgrade, retention and restore
- [ADR 0005: Decision tables and publication](./adr/0005-decision-tables-publication.md) — `draflow.decisionTable` FIRST/UNIQUE, the canonical digest rule, host-owned publication, saved tests, the `table` and `manage` subpaths
- [ADR 0006: Rule Designer](./adr/0006-rule-designer.md) — the optional `@draflow/rule-designer` package, host-owned schemas, read-only unreadable definitions, change and publish events, no U1 or S2 in Draflow
- [ADR 0007: Automation trial](./adr/0007-automation-trial.md) — virtual time, isolated samples, mock operations and stop conditions

## Conventions

- Analysis claims are labelled **observed**, **derived**, or **inferred**.
- Source references use `path:line` so they can be checked against the n8n commit
  `8bef9c8156d0b225672f57da1fc096d7714e2316`.
- No n8n code is copied. See the license note in the analysis.
