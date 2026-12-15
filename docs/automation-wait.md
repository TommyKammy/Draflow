# 自動化の待機と再開

[定義と公開](automation.md) の後、ホストは起点の発生時刻、対象、入場回を確定する。時刻はすべて epoch ミリ秒の安全な整数。対象が同じでも入場ごとに別の `eventId` を発行し、返信などの取り消しには対象の入場回を `entryId` として残す。再配送では変えない。

## ホストとの境界

1. ホストは認可した公開版、当時のカタログ、参照先の Rule の写しを `AutomationSource` として渡す。登録した各 Rule の入力スキーマは対応するイベントの全項目と整合させる。公開時の digest はホストが確認する。親があるときは [確定した親の記録](automation-causality.md) を使う。
2. `prepareAutomation(source, occurrence, parent)` は起点の条件、入力型と選択肢、固定値と起点項目の対応、コマンドの上限、循環を確認する。見送りと停止は理由を監査記録に残す。`scheduled` なら返った `schedule` を操作 ID で一意に保存する。期限は配送時刻に関係なく `occurredAt + afterMs`。待機なしなら起点時刻がそのまま実行予定時刻になる。
3. ホストは JSON にした予約の永続化、時計、復旧方法を選べる。[サンプル](../examples/automation-wait.mjs) は SQLite の業務 DB と既存の NodeHost を使う。固定した notify 専用のグラフを登録し、`operationId` を保持するイベントキーで一度だけ受け付ける。Wait に絶対期限を渡し、台帳に残った継続から再開する。DB 保存と受付の間に停止した場合は元の outbox を再配送する。新しい公開版を渡しても保存済みの予約を優先する。
4. 返信時は元の操作 ID から予約を引き、`checkCancellation(schedule, signal)` でイベント、入場回、対象、任意の条件を確認する。異なる回の取り消しは無視する。取り消しを先に業務 DB で確定し、タイマーの後処理として run を取り消す。予約前に返信を受けた場合は業務状態にも退出を反映し、元の予約が届くまで取り消しを保持して再配送する。
5. 期限時に Host Command を受けたら、取り消しと同じロックの中で現在の権限と最新状態を取得する。`checkDeadline(schedule, now(), current)` が `ready` のときだけ業務更新または通知 outbox の追加とコマンドの受領記録を一括で確定する。起点で解決した引数は再計算しない。まだ期限前なら再試行し、状態の消失、再入場、対象の相違、再判定の不成立は理由を保存する。取得障害は「消失」と区別し、判定を確定せずに再試行する。
6. [ADR 0004 §4](adr/0004-modes-commands-lifecycle.md) に従い、取り消しが先なら送信中のコマンドも適用しない。適用が先なら取り消しで取り消せたとは報告しない。通知 outbox の外部配送には送信先の冪等性が別途必要になる。

## 確認

サンプルは組織・プロジェクトごとに業務 DB を分け、固定の通知操作を扱う。初期設定で管理者が `app.setNotifyPermission(自動化ID, true)` を実行する。権限がない場合は期限時に `permission_denied` を記録する。任意の Workflow 参照や外部配送は扱わない。最新状態はデータの変更時に更新し、古いイベントの配送時に巻き戻さない。[サンプルホストの適合性試験](automation-conformance.md) で公開から実行までを確認できる。

```sh
pnpm exec tsc -b apps/server packages/automation
node --test apps/server/test/automation-wait.test.mjs
```

SQLite では時計を差し替えて10時開始、10時30分返信、10時40分再入場を再現し、再起動後も11時は0件、11時40分は1件を確認する。独立した2接続で同じ操作の確定も競合させる。`DRAFLOW_TEST_POSTGRES` を指定すると配送遅延の試験は PostgreSQL の共有台帳で実行する。
