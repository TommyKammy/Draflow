# Draflow v0.1.0 · Developer Preview

Use this preview to evaluate the editor and decision engine in a host application.
The [changelog](../CHANGELOG.md) describes the features. The version identifies
the software distribution. The earlier [v0.3 proposal](v03-completion.md)
tracks design milestones separately.

## Install in an empty project

Use Node.js 22.13.0 or later. For the GitHub distribution, put all 12
`draflow-*-0.1.0.tgz` assets and `SHA256SUMS` from the same release in an
empty directory. For a local build, use the directory produced by
[preparing a candidate](#prepare-a-candidate). The npm registry is not needed.

Run the following in an empty project directory. Replace the path with the
absolute path to the assets. Stop if any file is missing or fails verification.

```sh
DIST=/absolute/path/to/release-dist/v0.1.0
(cd "$DIST" && shasum -a 256 -c SHA256SUMS)
```

On Linux, `sha256sum --check SHA256SUMS` also works. Check that all 12 files
passed. Then install and load the engine.

```sh
npm init -y
npm install --offline --ignore-scripts --no-audit --no-fund "$DIST"/draflow-*-0.1.0.tgz
node --input-type=module -e "import { NodeRegistry } from '@draflow/core'; console.log(new NodeRegistry().constructor.name)"
```

The last command prints `NodeRegistry`. See the [embedding guide](embedding.md)
for the five-package editor setup and individual dependencies. Keep the tarballs
available to your build system if its lockfile references local files.
Use the [source checkout](../apps/server/README.md) for the Node.js host,
durable workers and Prood integration.

## Decisions and external effects

| Goal | Contract | Limit |
| --- | --- | --- |
| Evaluate a frozen proposal | Enforce [strict validation](embedding.md#公開前に判断材料を検査する) on publication. Fix the input, business time, published definitions, node implementations and limits. | Strict mode is opt-in. External results cannot feed subsequent steps. A custom node's declaration relies on the host implementation. |
| Test a draft | Supply sample events, simulated replies and a virtual clock in an [automation trial](adr/0007-automation-trial.md). | The trial does not establish current business permissions or simulate every workflow graph. |
| Verify a past approval flow | Enable [decision audit](../apps/server/README.md#decision-audit) before execution. Re-evaluate supported completed runs with the recorded facts, including external replies. | Missing or expired evidence, unsupported nodes or incompatible builds give `unavailable`. A production redrive can send requests. |
| Apply an operation | The host rechecks access and business state and commits the mutation with an idempotency receipt. | A timeout can leave the outcome uncertain. Keep an inconclusive lookup in review. A missing receipt alone cannot authorize a retry. |

Decision replay covers supported UTC, `id-v1` graphs. Subworkflows, pagination
and arbitrary extensions are outside this scope. A match compares the decision
path and results. Run identifiers, elapsed time, exactly-once external delivery
and the correctness of a host's authorization policy are outside that comparison.
Protect the separate evidence store as business data and share it across workers.
See [ADR 0008](adr/0008-decision-audit.md) for retention and comparison details.

The reference integration pins [Prood 346a1d6](https://github.com/TommyKammy/Prood/commit/346a1d6bf7e94065f88a84924a888b26b23c2821)
and exercises SQLite and PostgreSQL 18. Prood owns approval rules, authorization,
final writes and business audit records. Its optional HTTP delivery mode requires
a [separate receiver](../apps/server/README.md#forward-http-delivery-contract)
for `POST /api/v1/prood/deliveries`. Verify other hosts and business workflows
with their own adapters before deployment.

## Compatibility during the preview

- The root version and the 12 public packages move together. Pin one complete
  release and keep its checksums. Local builds made before the first tag may
  also say `0.1.0`. Compare their bytes before reusing a cache or lockfile.
- Patch releases target compatible fixes. Minor releases during `0.x` may
  change public APIs or serialized formats. Record breaking changes and
  migration steps in the changelog. Keep published revisions immutable and
  change implementation IDs when changing evaluation behavior.
- The private `@draflow/host-conformance` test kit has its own version
  (currently `0.6.0`). `pnpm build && pnpm pack:packages` includes it in
  `packages-dist/` for hosts that vendor the kit. Keep that directory separate
  from public assets.
- The host uses ledger schema 13. Stop all processes, back up the ledger
  and decision archive, then let one upgraded process open the ledger before
  starting the rest. Mixed versions and in-place downgrades are unsupported.
  Follow the [upgrade and restore procedure](../apps/server/README.md#upgrading-the-ledger).

## Prepare a candidate

Use a clean checkout of the exact commit you want to test and pnpm 10.34.9.
Run from the repository root.

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm acceptance:check
pnpm test
pnpm release:prepare
(cd release-dist/v0.1.0 && shasum -a 256 -c SHA256SUMS)
```

The last pnpm command builds the workspace, packs the packages, exercises them
in empty hosts and stages the tested bytes with their checksums. It refuses to
overwrite a candidate. Move an existing directory aside before rebuilding.
Neither the command nor CI creates tags, uploads assets or publishes packages.

Before publishing, verify all five CI jobs on the intended `main` commit,
including the two-database Prood job. Build again from that commit and compare
the checksums with the reviewed candidate. Investigate any differences.
Record the full commit SHA in the release notes, tag that commit `v0.1.0`
and mark the GitHub Release as a **pre-release**. Attach only the 12 checked
tarballs and `SHA256SUMS`. Verify the downloaded assets in an empty project.
Use a new version for subsequent changes to published assets.
