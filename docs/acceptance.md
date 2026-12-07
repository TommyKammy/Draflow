# 受入ケースの対応表（企画書 v0.3）

機能拡張企画書 v0.3 の受入ケース（第7.9節の H-A01〜H-A13・H-B01、第14.2節）の 47 件を、それを確かめる試験と CI のジョブに結び付けた表である。[C1 計画](c1-plan.md)の C1-01 で作り、C1 の各 Issue で「一部」を「確認済み」に書き換える。

- **確認済み：** 期待する結果を確かめる試験があり、CI で走る。
- **一部：** 試験はあるが、ケースの一部が欠けている。「残り」に、足りないものと、それを扱う Issue を書く。
- **対象外：** 作らないと決めたもの（[D-C1-2](c1-plan.md#d-c1-2満たせないケースの扱いs-05x-07-の-simulationx-08-の削除)）。「残り」に、理由と見直す条件を書く。

**検査。** `pnpm acceptance:check`（`scripts/acceptance-check.mjs`、CI の `test` ジョブ）が、次のことを確かめる。

- 47 件がちょうど1回ずつ表にある。
- 状態が3つのどれかである。
- 「確認済み」と「一部」は根拠の試験を1つ以上持つ。根拠の各ファイルが存在し、そのケースの ID を書いている。試験を書き換えて ID が消えると、検査が落ちる。
- 「一部」は残りの Issue（`C1-` で始まる）を、「対象外」は見直す条件を書いている。
- 下の集計が表と合う。

ホスト担当のケースの根拠は、キットのケース（`packages/host-conformance/src`）である。キットは、Draflow のテスト用ホストに対して CI の `test` ジョブで走る（`packages/host-conformance/test/kit.test.ts`）。Prood に対しては Prood の CI で走る（キット 0.5.0 の 80 件、SQLite と PostgreSQL）。キット 0.6.0（84 件、C1-06）を Prood が取り込むのは C1-P1、Draflow の CI で Prood に対してキットを走らせるのは C1-P2 である。

**集計：** 確認済み 39・一部 7・対象外 1（計 47）。

## 承認（第7.9節）

| ID | 対象 | 状態 | 根拠 | CI | 残り |
| --- | --- | --- | --- | --- | --- |
| H-A01 | 承認・却下・期限切れ・取消の終端と不変 | 確認済み | `packages/host-conformance/src/approval-cases.ts`、`packages/host-conformance/src/business-cases.ts` | test（テスト用ホスト）、Prood の CI | |
| H-A02 | 申請の作成要求と、1つの申請への1つの待機 | 確認済み | `apps/server/test/approval-create.test.mjs`、`apps/server/test/approval-binding.test.mjs`、`packages/human-task/test/node.test.ts`、`packages/host-conformance/src/approval-cases.ts` | test、shared-ledger | |
| H-A03 | 受領記録のホストでの最終検証 | 一部 | `packages/host-conformance/src/business-cases.ts`、`packages/host-conformance/src/approval-cases.ts` | test、Prood の CI | 目的の違う承認の拒否（キット 0.6.0 の `business.purpose`）を、Prood の CI で走らせる（C1-P1・C1-P2）。固定コミットの Prood は手元で合格した |
| H-A04 | 汎用の再開・ピン・テスト実行で承認を成立させない | 確認済み | `apps/server/test/approval-binding.test.mjs`、`packages/human-task/test/node.test.ts`、`apps/server/test/i1a-faults.test.mjs`、`apps/server/test/approval-recovery.test.mjs` | test、shared-ledger、prood-integration | |
| H-A05 | 障害の境界で消失・二重作成がない | 確認済み | `packages/host-conformance/src/approval-cases.ts`、`packages/host-conformance/src/business-cases.ts`、`apps/server/test/approval-conformance.test.mjs`、`apps/server/test/approval-recovery.test.mjs` | test、shared-ledger、Prood の CI | |
| H-A06 | 同じキーの別内容・同時の回答・期限ちょうど | 確認済み | `packages/host-conformance/src/approval-cases.ts`、`packages/host-conformance/src/multi-approval-cases.ts` | test、Prood の CI | |
| H-A07 | 対象の版と対象の変更の検出 | 確認済み | `packages/host-conformance/src/business-cases.ts` | test、Prood の CI | |
| H-A08 | 再送と redrive で二重に適用しない | 確認済み | `apps/server/test/approval-create.test.mjs`、`apps/server/test/approval-conformance.test.mjs`、`packages/host-conformance/src/business-cases.ts`、`apps/server/test/approval-recovery.test.mjs`、`apps/server/test/i1a-faults.test.mjs` | test、shared-ledger、prood-integration、Prood の CI | |
| H-A09 | 取消と最終 commit の競合 | 確認済み | `packages/host-conformance/src/business-cases.ts` | test、Prood の CI | |
| H-A10 | 照会期限・取消の伝播・再開の配送 | 確認済み | `apps/server/test/approval-query-cancel.test.mjs`、`apps/server/test/approval-conformance.test.mjs`、`packages/host-conformance/src/approval-cases.ts`、`apps/server/test/observations.test.mjs` | test、shared-ledger、Prood の CI | |
| H-A11 | Draflow は回答を受け取らず、決定イベントを照合する | 確認済み | `apps/server/test/approval-decision.test.mjs` | test、shared-ledger | |
| H-A12 | Phase 4.4 の承認の例の継続を保つ | 確認済み | `apps/server/test/continuation.test.mjs` | test、shared-flows | |
| H-A13 | 早着・重複・不一致・終端済みの決定 | 確認済み | `apps/server/test/approval-decision.test.mjs`、`apps/server/test/approval-query-cancel.test.mjs`、`apps/server/test/i1a-faults.test.mjs`、`packages/host-conformance/src/delivery-cases.ts` | test、shared-ledger、prood-integration、Prood の CI | |
| H-B01 | 複数人承認の集約・最後の回答の競合・失効 | 確認済み | `packages/host-conformance/src/multi-approval-cases.ts`、`apps/server/test/approval-conformance.test.mjs` | test、shared-ledger、Prood の CI | |

## 参照業務（第13.2節）

| ID | 対象 | 状態 | 根拠 | CI | 残り |
| --- | --- | --- | --- | --- | --- |
| I-01 | 期限変更申請の正常・却下・期限切れ・取消 | 確認済み | `apps/server/test/i1a.test.mjs`、`packages/host-conformance/src/command-cases.ts` | prood-integration（SQLite と PostgreSQL） | |
| I-02 | 手動変更後の適用の拒否、応答の消失、停止、redrive | 一部 | `apps/server/test/i1a-faults.test.mjs`、`packages/host-conformance/src/command-cases.ts` | prood-integration、test | 申請が Stale で終わること（C1-P2） |
| I-03 | 外部カレンダーへの反映と再送 | 確認済み | `apps/server/test/i1a-faults.test.mjs`、`packages/host-conformance/src/command-cases.ts` | prood-integration、test | |

## Rules

| ID | 対象 | 状態 | 根拠 | CI | 残り |
| --- | --- | --- | --- | --- | --- |
| R-01 | 定義・型・field・空のグループ・未知の版の事前検証 | 確認済み | `packages/rules/test/definition.test.ts` | test | |
| R-02 | missing/null・型の不一致・数値・文字列・集合 | 確認済み | `packages/rules/test/fixtures.test.ts`、`packages/rules/test/evaluate.test.ts` | test | |
| R-03 | 入力・定義・入れ子・条件数・出力・trace の上限 | 確認済み | `packages/rules/test/limits.test.ts` | test | |
| R-04 | Node とブラウザで同じ定義・入力の結果が同じ | 確認済み | `apps/demo/test/rules-equivalence.spec.mjs`、`apps/demo/test/rule-designer-demo.spec.mjs`、`packages/rules/test/boundary.test.ts` | browser、test | |
| R-05 | 定数出力、false/0/空文字/null、出力 schema、trace | 確認済み | `packages/rules/test/definition.test.ts`、`packages/rules/test/evaluate.test.ts` | test | |
| R-06 | 旧 If・Filter の意味を保つ | 確認済み | `packages/nodes/test/nodes.test.ts`、`packages/nodes/test/legacy-conditions.test.ts` | test | |
| R-07 | 新しい版の公開・依存の欠落で旧参照を保ち、別の版に移らない | 確認済み | `apps/server/test/rule-node.test.mjs`、`packages/host-conformance/src/rule-publication-cases.ts`、`apps/server/test/r2.test.mjs` | test、shared-flows、prood-integration | |
| R-08 | Rules だけを使う外部の利用者 | 確認済み | `scripts/package-check.mjs` | test（`pnpm package:check`） | |
| R-09 | Designer での JSON 往復と未知の AST | 確認済み | `packages/rule-designer/test/model.test.ts`、`apps/demo/test/rule-designer-demo.spec.mjs` | test、browser | |
| R-10 | 決定表の FIRST の順序・UNIQUE の複数一致・未一致と既定値 | 確認済み | `packages/rules/test/table.test.ts`、`packages/rules/test/fixtures.test.ts`、`apps/server/test/r2.test.mjs` | test、prood-integration | |
| R-11 | `integer: true` の field の小数・範囲外の値 | 確認済み | `packages/rules/test/definition.test.ts`、`packages/rule-designer/test/model.test.ts`、`packages/rule-designer/test/leaf.test.ts`、`apps/demo/test/rule-designer-table.spec.mjs` | test、browser | |
| R-12 | 既定の trace に値を入れず、評価器がハッシュを計算しない | 確認済み | `packages/rules/test/boundary.test.ts`、`packages/rule-designer/test/simulate.test.ts`、`apps/demo/test/rule-designer-simulator.spec.mjs` | test、browser | |

## State

| ID | 対象 | 状態 | 根拠 | CI | 残り |
| --- | --- | --- | --- | --- | --- |
| S-01 | 状態 ID・同じ元状態と event・循環・終端 | 確認済み | `packages/rules/test/state.test.ts` | test | |
| S-02 | 候補を認可として使わず、実行時に権限を検証する | 確認済み | `packages/host-conformance/test/kit.test.ts` | test、Prood の CI | |
| S-03 | 同じ行の CAS と関連データの競合 | 一部 | `packages/host-conformance/src/business-cases.ts`、`packages/host-conformance/src/change-set-cases.ts` | test、Prood の CI | Prood が `races` を実装し、キット 0.6.0 の `business.race-same-row`・`change-set.race` に合格する（C1-P1・C1-P2） |
| S-04 | guard の不正・未一致、commit の失敗で業務更新をしない | 確認済み | `packages/rules/test/state.test.ts`、`apps/server/test/host-command.test.mjs` | test | |
| S-05 | State 定義の変更・移行・廃止 | 対象外 | | | 状態の正本はホストにあり、Prood は Draflow の `state` で状態を判定していない。企画書第8.3節の移行の支援は作らない（I1b の D-B4、D-C1-2）。見直す条件：ホストが `@draflow/rules/state` で状態を判定するようになったとき |

## 業務更新と安全（第9章・第10章）

| ID | 対象 | 状態 | 根拠 | CI | 残り |
| --- | --- | --- | --- | --- | --- |
| X-01 | 業務 API の直接呼び出し、偽の approved、別の task・目的 | 確認済み | `packages/host-conformance/src/business-cases.ts`、`packages/host-conformance/src/command-cases.ts` | test、Prood の CI | |
| X-02 | 別のテナント・同名の ID・履歴・再送の結果 | 確認済み | `packages/host-conformance/src/approval-cases.ts`、`packages/host-conformance/src/business-cases.ts`、`packages/host-conformance/src/delivery-cases.ts`、`apps/server/test/operator.test.mjs` | test、Prood の CI | |
| X-03 | 同じコマンドの再送・別の内容・同じ operation の別コマンド | 確認済み | `packages/host-conformance/src/business-cases.ts`、`packages/host-conformance/src/command-cases.ts`、`apps/server/test/host-command.test.mjs` | test、Prood の CI | |
| X-04 | 業務更新の直後の停止で、更新と outbox が一緒に残る | 確認済み | `packages/host-conformance/src/business-cases.ts`、`packages/host-conformance/src/delivery-cases.ts`、`apps/server/test/i1a-faults.test.mjs` | test、prood-integration、Prood の CI | |
| X-05 | イベントの重複・逆順・自己トリガー | 確認済み | `packages/host-conformance/src/delivery-cases.ts`、`apps/server/test/i1a-faults.test.mjs` | test、prood-integration、Prood の CI | |
| X-06 | 定義の編集・公開・切り替えの権限と、過去の revision の不変 | 一部 | `apps/server/test/operator.test.mjs`、`packages/host-conformance/src/rule-publication-cases.ts` | test、Prood の CI | Prood が `prepareEditor` を実装し、キット 0.6.0 の `rule-publication.editor` に合格する（C1-P1・C1-P2） |
| X-07 | 履歴・simulation・部分実行・redrive のモード別の契約 | 一部 | `apps/server/test/i1a-faults.test.mjs`、`apps/demo/test/replay.spec.ts`、`packages/core/test/engine.test.ts` | test、browser、prood-integration | 承認ノードを NodeHost で部分実行、運用者の `redrive`（C1-04）。明示的な simulation は対象外（ADR 0004、D-C1-2）。見直す条件：本番に書かずに試したい需要が出たとき |
| X-08 | 保持の期限・移行・復元・未配送の照合 | 一部 | `apps/server/test/restore.test.mjs`、`apps/server/test/i1a-worker.test.mjs`、`apps/server/test/host-command.test.mjs`、`apps/server/test/approval-binding.test.mjs` | test、shared-ledger、shared-flows | 期限切れは対象外（Draflow は削除をしない、ADR 0004 §6、D-C1-2）。C1-08 で完了の記録に残す。見直す条件：保持の上限を決めたとき |
| X-09 | キットを Prood に適用し、Phase 8.3 の項目が後退しない | 確認済み | `.github/workflows/ci.yml` | prood-integration、Prood の CI | |
| X-10 | 運用者の役割による回答・業務操作を拒否する | 確認済み | `apps/server/test/i1a-faults.test.mjs`、`apps/server/test/i1b-faults.test.mjs`、`apps/server/test/approval-binding.test.mjs`、`apps/server/test/approval-recovery.test.mjs` | test、shared-ledger、prood-integration | |

## 構成と画面

| ID | 対象 | 状態 | 根拠 | CI | 残り |
| --- | --- | --- | --- | --- | --- |
| P-01 | SQLite と PostgreSQL で同じ原子性・期限・競合・冪等性 | 確認済み | `.github/workflows/ci.yml`、`apps/server/test/continuation.test.mjs`、`apps/server/test/composition.test.mjs`、`apps/server/test/sync.test.mjs`、`apps/server/test/restore.test.mjs`、`apps/server/test/operation-effects.test.mjs` | test、shared-ledger、shared-flows、prood-integration | |
| P-02 | 使わない機能を従来構成に混ぜない | 確認済み | `packages/rules/test/boundary.test.ts`、`packages/rule-node/test/boundary.test.ts`、`packages/rule-designer/test/boundary.test.ts`、`packages/human-task/test/boundary.test.ts`、`scripts/size-report.mjs` | test | |
| U-01 | 最小の画面・後続の UI・テーマ・キーボード | 一部 | `apps/demo/test/rule-designer-demo.spec.mjs`、`apps/demo/test/prood-u01.spec.mjs` | browser、prood-integration | Prood が、承認の画面の表示（目的と内容版、操作できない理由、確定した取消）とキーボード・focus を足し、Prood の試験で確かめる（[依頼書](c1-p1-handoff.md)の第3.3節、C1-P1）。取消の要求中は Draflow の運用 API が示す（C1-07） |

## 配布物のゲート（第14.1節）

受入ケースではないが、段階の完了に必要なゲートである。`scripts/package-check.mjs`（CI の `test` ジョブの `pnpm package:check`）が、実際の tarball から作った空のホストで次を確かめる（C1-03）。

| 第14.1節の項目 | 確かめ方 |
| --- | --- |
| Rules 単独 | `@draflow/rules` だけを入れたホスト。ES2022 の型だけで型検査し、Node で評価し、ブラウザ向けに bundle する |
| State 単独 | 同じホストで `@draflow/rules/state` だけを import する。遷移を計画し、bundle に table と manage の部品が入らないことを metafile で確かめる |
| 従来構成 | `core`・`nodes`・`element`・`runtime`・`storage` だけを入れたホスト。型検査と Node での実行が通り、案内の Custom Element と関数 API の例が、全部を入れたホストと同じバイト列に bundle される |
| 新機能を使う構成 | 全部を入れたホストで、Rule Evaluate・判定表・Rule Designer・承認ノード・キットを使う |
| 未使用の新機能の混入 | 全部を入れたホストでも、従来の例の bundle に `rules`・`rule-node`・`rule-designer`・`human-task`・`host-command` が入らないことを metafile で確かめる |
| DOM と Node 専用の部品 | `core`・`nodes`・`runtime`・`storage`・`human-task` をブラウザ向けに bundle し（`node:` の import があれば落ちる）、ECMAScript の組み込みと Web の標準のグローバルだけを残した Node のプロセスで、公開したワークフローと承認ノードを動かす。rules は ES2022 の型だけでの型検査で確かめる |
