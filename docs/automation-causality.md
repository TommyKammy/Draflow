# 自動化の循環停止と二重適用の防止

[自動化の定義](automation.md) を公開したホストは、起点イベントを購読先へ渡す時点で `@draflow/automation` の `planAutomationRun` を使える。既存のホストや自動化を使わないワークフローの受付は変わらない。

## 起点と派生元を記録する

1. ホストは業務更新とイベントを同じトランザクションで確定する。イベントの識別子 `eventId` はプロジェクト内で一意にする。再配送では同じ値を使う。手動更新や同じレコードの再入場には新しい値を割り当てる。
2. 独立したイベントでは `parentRunId` に明示的に `null` を渡す。自動更新から派生したイベントでは、更新を確定した実行の ID を記録する。ホストは対応する実行記録から `{ runId, trace }` を取り出す。利用者が入力した経路は使わない。
3. 公開済みの版を固定し、認可、条件判定、引数の解決を済ませてから次のように呼ぶ。親を取得できないとき、組織・プロジェクト・実行 ID が異なるときは失敗する。親情報を捨てて独立イベントとして再実行してはいけない。

```ts
import { planAutomationRun } from '@draflow/automation';

const event = { organization: 'org', project: 'support', eventId: 'entry-42', parentRunId: null };
const definition = { id: 'A', revision: 7, operation: 'increment' };
const plan = await planAutomationRun(event, definition, { recordId: 'item-3' });
// ホストが plan.trace と受け付けた runId を永続化し、業務更新を確定した後
const parent = { runId: 'run-a', trace: plan.trace };
const derived = { ...event, eventId: 'changed-43', parentRunId: parent.runId };
const next = await planAutomationRun(derived, definition, { recordId: 'item-3' }, parent);
// next.status === 'stopped'、next.reason === 'cycle'、next.trace.path は ['A', 'A']
```

`trace` は起点の `rootEventId`、今回の `eventId`、直前の `parentRunId`、今回の版、通過した自動化 ID の列 `path` を持つ。各実行の記録をたどると、どの版が次のイベントを生んだか分かる。`path` は条件に使う Rule の共有や自動化の改版に影響されない。A → A と A → B → A は最後の A を含む経路と停止理由を保存して受付を終える。兄弟の購読先や独立した更新は止めない。

## 受付と適用を分けて記録する

現行の自動化定義は1イベント・1自動化につき1操作を扱う。次の2つの値は [Rules の正規化 JSON と SHA-256](adr/0005-decision-tables-publication.md) で求める。実行環境には WebCrypto が必要になる。

| 値 | 入力 | ホストでの使い方 |
| --- | --- | --- |
| `operationId` | 識別用の文字列、組織、プロジェクト、イベント ID、自動化 ID | 永続受付の一意キー。試行番号、配送 ID、実行 ID は含めない |
| `fingerprint` | `trace`、操作の種類、解決した引数 | 同じキーで別の版や入力を受け取った場合に競合を検出する |

- **受付**　ホストは `operationId` を一意キーにして、受付の前に指紋と経路、停止時の理由を保存する。既存の指紋が違えば `idempotency_conflict` として拒否する。`status: 'start'` の場合だけ `NodeHost.accept` に同じキーと `keepKey: true` を渡す。実行 ID を保存してから配送を確認する。途中で停止しても同じキーで受け付け直せる。
- **業務適用**　[Host Command](adr/0004-modes-commands-lifecycle.md) に同じ `operationId`、操作の種類、固定した step を渡す。ホストは実行直前に認可と最新状態を確認する。適用、コマンドの受領記録、派生イベントを同じトランザクションで確定する。確定後に応答が失われた場合は `result` が保存済みの結果を返す。再送時も同じ入力に対して保存済みの結果を返す。再配送・再試行の可能性がある間は元の版と各記録を保持する。
- **外部送信**　重複排除できない宛先には記録付き HTTP の `delivery: 'manual'` と `operationKey: '={{ $json.operationId }}'` を使い、ワークフロー ID と step を固定する。結果不明なら送信記録が `unknown`、実行が `review` になる。再起動や別実行からの自動再送は行わず、`retryKeyed` も拒否する。運用者が宛先を照合し、適用済みと確認できれば `applied`、未適用と確認できれば `notApplied` とする。照合できるまで保留する。

## 試す

[ホスト例](../examples/automation-host.mjs) は1組織・1プロジェクトにつき1つの SQLite ファイルを使う。ファイルを別の組織やプロジェクトで開こうとすると拒否する。固定の `increment` ワークフローを使い、レコードの値を1増やす。実際の認可、発火条件、購読版の選択は組み込み先で行う。

```sh
pnpm exec tsc -b apps/server packages/automation
pnpm exec vitest run packages/automation/test/causality.test.ts
node --test apps/server/test/automation.test.mjs
```

[統合試験](../apps/server/test/automation.test.mjs) は実際の NodeHost を使い、取り消せない業務更新の前後、応答消失、2接続の同時確定、再起動、外部送信の保留を検証する。`DRAFLOW_TEST_POSTGRES` に試験用 PostgreSQL の接続先を設定すると Draflow の台帳を切り替えられる。ホスト例の業務 DB はどちらの場合も SQLite を使う。
