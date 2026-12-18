# Draflow

**Embeddable workflow automation with deterministic decisions and an interactive editor.**

**v0.1.0 · Developer Preview** · [Release notes](CHANGELOG.md) ·
[Installation, checksums and compatibility](docs/release.md)

Draflow is a from-scratch workflow editor and runtime inspired by n8n's interaction
model: a canvas of nodes, step-by-step execution, side-by-side input/output data,
drag-to-map expressions, pinning, partial runs, and execution logs.

An application can use Draflow to evaluate a proposed change from a person or
an AI agent. For example, freeze a proposed due date and the business time as
input, evaluate a pinned rule, and ask the host to apply the change. The host
checks current permissions and task state and commits the update and receipt
together. The editor and headless packages have no third-party runtime dependencies.

- For decisions over fixed inputs, enforce
  [strict validation](docs/embedding.md#公開前に判断材料を検査する) when publishing.
  External responses cannot feed later steps in this mode.
- For flows that branch on approvals or other external replies, the Node host
  can [record and re-evaluate decisions](apps/server/README.md#decision-audit)
  using the original replies. Recording is opt-in. Re-evaluation sends no requests.

The browser demo includes a persistent blank canvas, a Manual → Set example,
a priority routing example and an HTTP example with a host-supplied mock. Follow the
[embedding guide](docs/embedding.md) to build Manual → Set → If and embed
the editor using either the custom element or the vanilla API. This preview targets
GitHub Releases. From a checkout with dependencies installed, `pnpm release:prepare`
builds and tests the 12 public packages and writes tarballs and `SHA256SUMS` to
`release-dist/v0.1.0/`. It does not publish to npm or GitHub.

## Quick start

```bash
pnpm install
pnpm typecheck
pnpm test

pnpm build
node examples/run-workflow.mjs
pnpm size
pnpm package:check
```

Run `pnpm dev` to open the demo at the URL printed by Vite. Select **実行** in the
Manual → Set example to display one item containing `{"message":"Hello Draflow"}`.
The second page, `rules.html` (linked from the first), puts the
[Rule Designer](docs/rule-designer.md) on a host that keeps drafts, saved tests
and published revisions in localStorage.
On `automation.html`, the [Automation Editor](docs/automation-editor.md) combines host events,
published conditions, waits and operations into a draft. The demo host never sends real notifications.
Run `pnpm automation:check` with Chromium installed to exercise the
[sample automation host](docs/automation-conformance.md) and verify legacy installs.
Use the [automation adapter and conformance suite](docs/automation-conformance.md#共通アダプターと適合性試験)
to connect a durable outbox. The Node host provides [operator monitoring](apps/server/README.md#monitoring)
and [paged history with opt-in retention](apps/server/README.md#history-pages-and-retention).
To test the production embed in Chromium, run `pnpm build`,
`pnpm exec playwright install chromium`, then `pnpm test:browser`.

Pan the canvas with Space + drag or the middle mouse button. Use Ctrl/Cmd + wheel
to zoom around the pointer, or use the zoom and fit buttons. Click a node to
select it, Shift-click to toggle another, or drag the background to select a region.
With the canvas focused, `+` / `-` zoom, `0` restores 100%, and `1` fits the graph.

Choose **ノードを追加** to search the Node Creator by name or browse by category.
Click an output dot to add a connected node on that branch. To insert a node,
select an edge, then choose **接続にノードを挿入**. One Undo restores the original edge. Drag cards to move them on a
16-unit grid, or drag an output dot onto an input dot to connect nodes. Select a
card or an edge and press Delete to remove it. The toolbar supports Undo and Redo;
Ctrl/Cmd+D duplicates a selection and Ctrl/Cmd+C/V copies and pastes a subgraph.
Double-click a card or focus it and press Enter to open its details. Edit parameters
or settings. **Rename node** updates literal node references throughout the workflow in
one undoable edit. Duplicating or pasting connected nodes updates references within
the copied selection. Expressions that calculate a node name at runtime keep their
original logic. Choose **Execute step** to run through that node. Input and Output
show each port separately. Choose a run, port, and item to inspect its data in
Schema, Table, or JSON. Table pages contain up to 100 rows.

Use **Execute previous nodes** to run the selected node’s ancestors and preview
the input they route to it. You can leave a required field such as URL empty
while collecting input. Fix or discard malformed JSON or expressions first.
The destination has no execution log entry or new output until it runs.
Both partial execution actions reuse successful upstream results, even after a
later step fails. Editing a node invalidates its result and downstream results.
Nodes that prohibit pinning always run again. **Run workflow** starts fresh.
Open a row in **Execution log** to inspect its input and output by node
and run index. **Stop** cancels the active run. **Clear execution** removes
displayed results and the partial execution cache while preserving edits and pins.

For keyboard editing, Tab to **Add node** or **Connect nodes**. The connection
dialog lists output and input ports with their slot indices. Press Enter on a
node card to edit it, select an input field and use **Insert** to map it, then
choose **Execute step**. Closing the details dialog returns focus to the card.
On narrow screens, use the Input, Node and Output buttons to switch panes.

In **Map from**, choose the current input or an upstream node. Select a field,
then use **Insert** at the destination parameter, or drag the field onto it.
For a JSON object, **Add property** maps the selected field under its own name
and leaves existing keys intact. **Insert at cursor** embeds a value in text.
In JSON, select a value such as
`null` or put the cursor inside a string, `{}` or `[]`. Mapping `amount` onto
the selected `null` in `{"total": null}` produces `{"total": "={{ $json.amount }}"}`
and keeps numbers numeric at runtime. **Replace value** replaces the entire
parameter. Use **Expression** to convert a reference such as `$json.amount`
or a template such as `Hi {{ $json.name }}`. **Fixed** restores the previous
text while the dialog is open. For example, `={{ $('Source').item.json.amount }}` follows the
selected item's lineage through a Filter. **Pin output** saves a single main
output (including an empty array) in the workflow for subsequent runs.

New HTTP Request nodes in the editor omit the DELETE body. Enable **Send body
on DELETE** if the endpoint expects one. Existing v1/v2 nodes without
`sendDeleteBody` retain their previous behavior, including the default `{}`.
HTTP timeouts must resolve to an integer between 1 and 300000 milliseconds
before sending a request.

The demo saves edits in localStorage after 500 ms and restores them on reload.
Embedded hosts can supply their own `ports.storage` or listen for `draflow-change`.

After building, run `pnpm bench:canvas` to measure rendering, panning, zooming and node dragging
in the production embed. [M1 baseline and measurement conditions](docs/implementation.md#m1-canvas-baseline).

## Route items by priority

Select **優先度で振り分け（平日15分ごと）** in the demo, open the workflow and run it.
The [sample workflow](apps/demo/public/priority.json) sorts six requests by score,
keeps the highest score for each ID and routes the top four requests. Open Switch
to inspect one item on each output. The browser runs once on demand. On the
[Node host](apps/server/README.md#scheduled-triggers) the schedule fires every
15 minutes on weekdays from 09:00 through 17:45 in Tokyo.

| Standard node | Behavior |
| --- | --- |
| Switch | Tries Case 1 through Case 3 in order using If v2 comparisons. Empty cases are skipped. The first match wins. Fallback is always `main[3]`. |
| Sort | Applies each field in order, ascending or descending. Ties keep input order. Null and missing values sort last in both directions. |
| Remove Duplicates | Keeps the first row per combination of fields within this input. With no fields, compares the entire JSON object regardless of property order. A missing key stops the node. |
| Limit | Keeps the first or last N items in their original order. N is a non-negative integer, evaluated once against the first item. |

Map input fields into Sort and Remove Duplicates or type paths such as
`customer.id` and `prices[0]['unit cost']`. The retained items keep their
binary attachments and links to the original rows.

## Synchronize order lines

The [order synchronization workflow](examples/order-sync.json) runs from a signed
Webhook or a one-minute schedule on the Node host. Both triggers read the same
orders API. Split Out emits one item per element of the top-level `data` array,
replacing that field with the element and retaining its siblings. An empty array
emits zero items. Filter keeps the approved lines. Aggregate collects their rows in
`items` and computes their `count` and the numeric `total` of `data.amount`.
The final HTTP node posts that object to the totals API. The sum field is optional and, when set, requires a finite number
in every row. To use your own API, configure the two URLs and the host's
`orders-read` and `orders-send` credential grants before publishing.

Aggregate preserves one `pairedItem` link per contributing row in input order.
After aggregation, use `$json.items` for the rows that passed the filter.
The existing `$("Split lines").item` lookup follows the first matching lineage
when several lines contributed. If no lineage matches, `.item` falls back to
the named node's first output item. Use `$("Split lines").itemFrom("main", 0, 0)`
to follow the current node’s first input row and leave a missing ancestor
undefined. To choose a specific output of Split Out,
use `$("Split lines").itemMatching(index)` with its zero-based output index.

## Documents

| Document | Contents |
| --- | --- |
| [n8n analysis](docs/analysis/n8n-analysis.md) | What n8n does, how its engine and UX work, what to port and what to drop |
| [REA evidence](docs/analysis/rea-evidence.md) | Static analysis of the shipped n8n editor, with evidence IDs and limitations |
| [Draflow design](docs/design/draflow-design.md) | Package layout, data schema, node SDK, expression engine, runtime, UI, budgets, roadmap |
| [Implementation status](docs/implementation.md) | What exists today, API examples, tests, size, and what is next |
| [Automation catalog](docs/automation.md) | Register host events and operations, check argument bindings and pin published revisions |
| [Rules R1a plan](docs/rules-r1a-plan.md) | `@draflow/rules`: semantics, limits, issue breakdown, and measurements |
| [Rules R1b plan](docs/rules-r1b-plan.md) | Optional Rule Evaluate node: decisions, node contract, issue breakdown, Phase 8.4 fit |
| [H1a plan](docs/h1a-plan.md) | Single approval on the Draflow side: what existing waits and receipts cover, the host approval port, issue breakdown |
| [ADR 0001: Rules package](docs/adr/0001-rules-package.md) | Why Rules is a standalone package, and the `strict/1` semantics |
| [ADR 0002: Rule Evaluate node](docs/adr/0002-rule-node.md) | Why the workflow node is its own opt-in package, and the two core extensions it needs |
| [ADR 0003: Approval binding](docs/adr/0003-approval-binding.md) | How a workflow waits on a host-owned approval without ever deciding it |
| [ADR 0007 — Automation trial](docs/adr/0007-automation-trial.md) | Test draft automation with sample events, simulated replies and a virtual clock |
| [ADR 0008 — Decision audit](docs/adr/0008-decision-audit.md) | How hosts archive decision inputs and compare a past run without sending requests |

## Direction

- TypeScript 7.0.2 (`tsc -b`, project references)
- Zero runtime dependencies
- Shadow-DOM web component, like [Nobita](https://github.com/TommyKammy/Nobita)
- Safe expression engine by default; host-injected code execution as opt-in
- Plain JSON workflows and run data
- Host adapters for storage, credentials, HTTP, scheduling, and webhooks

## Extension scope and non-goals

Rules, decision tables and state-transition evaluation can be embedded independently.
The optional Rule Designer edits conditions and tables, compares revisions and runs
saved examples. Hosts authorize publication and store immutable published revisions.
Runs resolve their pinned revision. State evaluation lives in `@draflow/rules/state`.

Draflow waits for approval decisions and coordinates recovery. The host owns the
approval record, assignment, inbox, identity, authorization and final business update.
Prood verified this boundary for due-date changes and agent change sets. Users
see business status from the host's records. Draflow exposes run state to operators.

Non-goals for proposal v0.3 include a generic integration catalog, an embedded
agent platform, generic AI evaluations, n8n queue-mode compatibility, collaborative
editing, general workflow version history, an enterprise identity suite, a shared
end-user inbox, a built-in approval
store, form or State designers, and full workflow simulation. The completion record
lists the conditions for revisiting these choices and the limits on retention and
state-definition migration. [Proposal v0.3 completion record](docs/v03-completion.md)

## License

Draflow is released under the [MIT License](LICENSE).

### n8n notice

n8n is licensed under the Sustainable Use License, not an OSI license.
Draflow is a clean-room implementation based on observed behavior and public
interfaces. No n8n source code, CSS, or assets are copied.
