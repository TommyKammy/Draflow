# サンプルホストで自動化を検証する

確認待ちになったレコードに対し、期限まで返信がなく、まだ確認待ちなら担当者に案内を1件登録する。通知件数は業務 DB の `notifications` に確定した送信待ちの行数で数える。外部サービスへの配送は行わない。

## 繰り返し実行する

リポジトリのルートで Node.js 22 系の最新版と `package.json` 指定の pnpm を使う。Playwright が `127.0.0.1:4176` を使用する。

```sh
pnpm install --frozen-lockfile
pnpm exec playwright install chromium
pnpm automation:check
```

[実行スクリプト](../scripts/automation-check.mjs) はビルド後に各試験を実行し、最後に環境ごとの結果を表示する。失敗が1つでもあれば終了コードは非0になる。

| 表示 | 判定 |
| --- | --- |
| PASS | その行のコマンドが成功。個別の件数とスキップは各ランナーの集計を参照 |
| FAIL | テスト失敗または実行環境の不備。Chromium 未導入も失敗になる |
| SKIP | `DRAFLOW_TEST_POSTGRES` 未設定のため共有台帳の試験を未実施 |

PostgreSQL 18 の**試験専用 DB** を用意し、接続文字列を環境変数 `DRAFLOW_TEST_POSTGRES` に設定して同じコマンドを実行すると、SQLite 単独の試験に加えて共有台帳も確認する。共有台帳で共通アダプターの適合性、循環、重複配送と応答消失、外部送信の結果不明、配送遅延を確認する。業務 DB、時計を差し替える試験、独立した書き手の競合試験は SQLite を使うため、集計は `PostgreSQL + SQLite` と表示する。CI では [test、browser、shared-ledger](../.github/workflows/ci.yml) に分けて実行する。

## 共通アダプターと適合性試験

`@draflow/automation` の `createAutomationHostAdapter(ports)` は、イベントから実行を予約し、再配送時に最初の確定結果を返す。ホストは認可済みの組織・プロジェクトごとに接続を作り、公開版、業務 DB のイベント、親の確定記録を `deliver(source, event, parent)` に渡す。[型定義](../packages/automation/src/host.ts) と [SQLite の実装](../examples/automation-wait.mjs) で各関数の入出力を確認できる。

| ホストが実装する関数 | 守ること |
| --- | --- |
| `read` | 組織、プロジェクト、自動化 ID、イベント ID の組で照会する。版はキーに含めない。イベントは JSON として保存し、同じキーで内容を変えない |
| `supports` | 新規受付に対応する操作とワークフローを限定する。既存の予約は保存済みの版で扱う |
| `commit` | 同じキーをロックして再照会し、先に確定した結果を優先する。予約にはイベントと計画を保存する。見送りと循環停止は監査と一緒に確定する。入力不備などの `rejection` は診断だけ記録し、再試行を許す |
| `accept` | 保存済みの `schedule.plan.operationId` を重複排除キーにして実行 ID を返す。応答消失後も同じ ID を返せるよう、サンプルは `keepKey: true` を指定する |
| `attach` | 実行 ID を一度だけ関連付ける。再配送でも呼ばれるため、既存の ID を上書きせず、保存済みの ID と最新の取消状態を返す |
| `cancel` | 取消済みの実行に停止を要求する。失敗時は例外を返し、元のイベントの再配送で同じ実行 ID に再試行できるようにする。停止済みの実行への再要求は成功として扱う。業務確定時にも取消、権限、現在の入場回を再確認する |

業務側の状態更新、権限管理、公開、通知の確定と外部配送はホストが担当する。配送エラー時は元のイベントを再送する。状態を再び入場時点に戻すと、後から届いた返信が失われる。

組み込み先で次の試験を実行する。空の試験用領域を用意し、実行条件を満たす独立イベントと試験終了後に期限を迎える公開版を使う。外部送信は無効にする。

```ts
import type { AutomationSource, AutomationOccurrence } from '@draflow/automation';
import { runAutomationConformance, type AutomationConformanceHost } from '@draflow/automation/conformance';

export async function verifyHost(host: AutomationConformanceHost, source: AutomationSource, event: AutomationOccurrence) {
  await runAutomationConformance(host, source, event);
}
```

`host.deliver` を実際の受付処理につなぎ、`restart` で同じ DB を開き直す。`counts` では予約、実行、停止、停止監査の各件数を永続化された記録から独立に数える。[試験ホストの接続例](../apps/server/test/automation-wait.test.mjs) では、実行が待機に入ってから数える。範囲外のイベント拒否、入力修正後の再試行、同時配送、循環停止、再起動後の版固定、同一 ID での内容変更を検査する。違反時は例外が発生する。

## 組み込み例

1. [カタログ](../apps/demo/automation-catalog.ts) で起点 `entered`、取り消し `reply`、操作 `notify` と入力型を登録し、[Rule](../apps/demo/automation-rules.ts) の版と digest を固定する。[デモホスト](../apps/demo/automation.ts) は下書きと公開履歴を分け、[公開前の検証](../apps/demo/automation-publication.ts) 後に権限、編集状態、版の競合を再確認して保存する。
2. [実行ホスト](../examples/automation-runtime.mjs) の `openReminderRuntime` に既存の空ディレクトリ、組織、プロジェクトを渡す。業務状態は `business.db`、実行台帳は `ledger.db` に保存する。台帳を PostgreSQL に切り替えるには `connectionString` を渡す。SQLite では `now` で時刻を注入できる。
3. 初回にだけワークフローを有効化し、通知権限を与える。再起動時は同じ保存先で開き直す。再起動のたびに権限を付け直すと、待機中に取り消した権限が復活する。

```js
import { openReminderRuntime } from './examples/automation-runtime.mjs';
import { reminderWorkflow } from './examples/automation-wait.mjs';

const runtime = openReminderRuntime({ directory, organization, project, now });
const { app, host } = runtime;
host.activate('reminder', host.publish(reminderWorkflow()));
app.setNotifyPermission('custom', true); // 管理者が固定の通知ルートを許可

// 入場時の状態更新。再配送ではこの更新を繰り返さない。
app.setCurrent(fields.record, { entryId: eventId, fields });
const event = { organization, project, event: 'entered', eventId, occurredAt, fields, parentRunId: null };
const run = await app.deliver(host, { definition, catalog, rules }, event);
// 返信を受けた場合だけ、入場回を指定して取り消す。
if (run.schedule && receivedReply) {
  app.cancel(host, run.operationId, { event: 'reply', entryId: eventId, fields: { record: fields.record } });
}
await runtime.close();
```

変数の具体値と時刻を進める手順は [ブラウザーと実行ホストをつなぐ試験](../apps/demo/test/automation-conformance.spec.mjs) にある。試験では Playwright がブラウザーの公開済み定義を読み取り、Node 側のカタログと Rule に組み合わせる。デモの localStorage は単一利用者向け。実運用ではサーバーで認可・検証した公開版を保存し、イベントやブラウザーから権限を受け取らない。

[通知処理](../examples/automation-wait.mjs) は自動化 ID と入場回で重複を除き、期限時に最新の状態と通知権限を確認する。通知、受領記録、操作 ID ごとの監査記録 `reminder_audit` を同じトランザクションで確定する。監査には自動化 ID、版、結果、判定時刻を残す。取り消しも同じ書き込みロックを使う。[待機と再開](automation-wait.md) に再配送や取り消しの順序を記載している。

## ブラウザーで追う手順

`pnpm dev` で「自動化」から「空の定義から作成」を開く。実行ホストとの接続まで再現するにはビルド後に `pnpm exec playwright test automation-conformance.spec.mjs --headed` を使う。

1. 「確認待ちになった」を起点とし、実行条件と期限時の再判定に「確認待ちが続いている」v2 を選ぶ。45分後に実行し、「返信が届いた」で取り消す。両方の対象をレコード ID にし、取り消し条件に「担当者からの返信」v1 を指定する。
2. 「案内を送る」を選び、ワークフローは指定せず、宛先に担当者 ID、案内文に「確認のお願い」、優先通知に「いいえ」を設定して保存する。「下書きを試す」で期限まで進め、変更なしなら予定1件、返信ありなら予定0件、実送信は両方0件と確認する。
3. v1 を公開する。90分と「再確認のお願い」に変更して v2 を公開する。試験ではここで入場し、待機を開始する。
4. 公開履歴で45分と90分の差を確認し、v1 を下書きに復元して v3 として再公開する。既存の待機は再起動後も45分時点で0件、90分時点で v2 の案内が1件。次の入場は v3 の45分後に判定し、その直前までに確認待ちが解除されていれば追加0件となる。
5. v3 の開始条件を満たさない入場を1件渡す。実行条件と期限時の再判定を「条件なし」に変えて v4 を公開する。再起動後に同じイベントを渡しても、v3 の `condition_failed` が返り、見送りの監査1件、予約と通知の追加0件となる。

## 受け入れ条件と試験の対応

| 確認内容 | 期待結果と根拠 |
| --- | --- |
| 試行の隔離 | [Chromium](../apps/demo/test/automation-trial.spec.ts) で通信と保存なし。[接続済みホスト](../apps/server/test/automation-trial.test.mjs) で模擬成功・応答未指定・模擬失敗とも業務更新、通知、HTTP、実行予約が各0件。同じ入力の本実行で1件 |
| 作成・公開・復元 | [一連の操作](../apps/demo/test/automation-conformance.spec.mjs) で公開した定義のまま再起動、再配送、再判定まで確認。最新状態で条件不成立なら `recheck_failed`。[履歴](../apps/demo/test/automation-history.spec.ts) で復元元と旧版の不変性を確認 |
| 期限、取り消し、再入場 | [待機試験](../apps/server/test/automation-wait.test.mjs) で期限到達時の並行確定は1件、1ミリ秒前の取り消しは0件。10時入場、10時30分返信、10時40分再入場では11時に0件、11時40分に1件。遅れた旧イベントは `entry_changed` |
| 認可と監査 | [待機試験](../apps/server/test/automation-wait.test.mjs) で待機中の権限取り消しは `permission_denied`、再許可後の再配送も0件。監査失敗時は全体がロールバックし、再試行で通知と監査を各1件確定 |
| 重複、応答消失、循環 | [ホスト試験](../apps/server/test/automation.test.mjs) で競合や応答消失後も更新1件。結果不明の外部送信は `review` で停止し再送なし。A→A と A→B→A は `cycle`。A、B、独立した次の A の計3件を適用 |
| 受付時の見送り | [待機試験](../apps/server/test/automation-wait.test.mjs) で条件不成立・循環停止を再起動後も再利用。別々の接続で見送りと予約が競合しても結果は一つ。監査失敗時は受付も取り消し、再試行できる |
| 試行と本番計画 | [比較試験](../packages/automation/test/trial.test.ts) で起点・期限の条件、対象消失、長い未参照値、Rule 入力と引数上限を同じサンプルで比較する |
| 既存ホスト | [配布物試験](../scripts/package-check.mjs) で従来の5パッケージだけを空のホストに導入し実行。追加依存なし、従来の組み込み例2種のバンドルは追加機能の同居時とバイト単位で一致。[既存例](../examples/run-workflow.mjs) も標準ノードだけで実行 |
