# Changelog

## v0.1.0 — Developer Preview

The first Draflow preview is for developers embedding workflows in an application.
It covers the editor, headless engine, optional decision tools and a reference
Node.js host. Prood is the reference integration for this release.

### What you can try

- Build a workflow on the canvas, inspect individual items, pin inputs and
  rerun part of a graph. Run the same workflow model headlessly.
- Publish rules and decision tables with fixed revisions. Inspect a draft for
  dependencies on the clock, environment or external results before enforcing
  strict validation.
- Try an automation draft with sample events, a virtual clock and simulated
  responses. Test approval waits and recovery with a durable host.
- On the Node.js host, opt into recording selected decisions. Compare a completed
  run with its original revision or another published revision using recorded
  inputs and replies. This check does not issue approvals, apply commands,
  fetch rules or send HTTP requests.

### Before integrating

- The 12 ESM packages include TypeScript declarations. Install matching tarballs
  from the same release. The server and Prood worker run from the source checkout.
- The application owns authorization, approval policy, concurrency checks,
  atomic writes, idempotency and business audit records. A matching replay
  only establishes agreement with the recorded facts.
- Existing Node.js host deployments should back up the ledger and any separate
  decision archive before upgrading to ledger schema 13. Historical runs do
  not acquire evidence retroactively.

See the [installation and compatibility guide](docs/release.md) for checksums,
supported replay scenarios and deployment limits.
