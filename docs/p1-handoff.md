# Prood P1 委託ブリーフ

機能拡張企画書 v0.3 の P1（Prood 側の準備）を、Prood リポジトリの開発担当に委託するための文書である。Draflow 側の成果（H1a・H1b）から、Prood が実装する範囲、合格の基準、適合試験キットの使い方をまとめる。

- **基準の版。** Draflow main `b937d87`（H1b-03 と本書まで）、Prood main `bdeb39f`、企画書 v0.3。
- **読む人。** Prood の実装担当（エージェントを含む）と、委託する PO。最後の「指示文」は、そのまま渡せる形にした。
- **リンク。** Prood のリポジトリから読めるよう、Draflow のファイルは GitHub の固定コミットで示す。

## 1. 目的と完了条件

P1 の目的は、Prood を I1a（タスク期限変更申請の縦断例）のホストにすることである。承認記録の正本は Prood に置き（PO 決定 D1）、Draflow は回答を受け取らない。Draflow は Prood に承認申請の作成を要求し、Prood が確定した決定イベントに従って分岐する。

| Issue | 内容 | 完了条件 |
| --- | --- | --- |
| P1-01 | 承認記録（Prood の通常承認の拡張）と、決定イベントの outbox | 適合試験キットの承認記録契約（企画書第7章）の case に合格する |
| P1-02 | 期限変更申請と、その適用コマンド | 適合試験キットの業務更新契約（企画書第9章）の case に合格する。`stale_subject` を判定する |

合格は、Prood の CI で `conformanceCases` を Prood の実装に対して実行し、対象の case がすべて passed になることで判定する。キットは Prood の永続化を経由して実行する。SQLite と PostgreSQL の両方で通すことを推奨する。同時実行と障害境界の case は、実際のトランザクションの上でなければ意味がないためである。

## 2. 分担

| 責務 | 担当 | 時期 |
| --- | --- | --- |
| 承認申請の作成、承認者の解決と割当の固定 | Prood | P1-01 |
| 回答の受付、本人性・権限の判定、集約、期限、取消、終端の確定 | Prood | P1-01 |
| 承認完了記録（receipt）と決定イベントの outbox（終端と同じトランザクション） | Prood | P1-01 |
| 期限変更申請の記録と状態、適用コマンド、最終検証 | Prood | P1-02 |
| 承認待ちの wait、作成要求、決定イベントの照合、分岐、取消の伝播 | Draflow | 完了（H1a） |
| 複数人承認の Draflow 側（変更なし。集約はホスト） | Draflow | 完了（H1b） |
| 適合試験キットとテスト用ホスト | Draflow | 完了（H1a-05、H1b-01・02） |
| Prood のワーカーへの承認ノードの登録、port の接続、決定イベントの配送、縦断例 | 両方 | I1a |

## 3. 作業範囲

### P1-01　承認記録と決定イベント

企画書第4.5節と第7.0〜7.7節の契約を、Prood の既存の通常承認（`packages/domain/src/collaboration.ts` のタスク承認）を拡張して実装する。Workflow から来た申請と日常の申請は、同じ受信箱とデータモデルを使い、属性で区別する（D1。受信箱を2系統にしない）。

- **申請の識別。** 申請は `operationId`・承認 step・`occurrence` で一意になる。Draflow からの作成要求はこの3つと冪等キーで冪等にする。同じキーで内容が違えば `conflict` とする。
- **申請が固定する内容。** 承認対象の内容版、定義 revision、承認方針（`policyId` と `policyRevision`）を持たせる。
- **承認方針。** 方針が承認者を解決し、作成時に割当を固定する。
  - 解決した承認者が0人なら作成を拒否する。
  - 申請者自身が含まれる場合も、作成を拒否する（自己承認）。
  - H1a の水準では、2人以上に解決した方針も拒否する。
- **回答。** 本人性・割当・現在の権限を判定してから受け付ける。
  - 終端は一度だけ確定し、その後は変わらない。
  - 同じ回答の再送には、保存した結果を返す。
  - 期限ちょうどの回答では、期限切れが勝つ。
- **期限の巡回。** Prood の共有スケジューラで実行する。1回分をまとめて確定するか、何も確定しないかのどちらかにする。
- **取消。** 権限のある利用者による task の取消と、Draflow からの取消（キーで冪等）の両方を扱う。
- **receipt と決定イベント。** 終端の確定と同じトランザクションで、receipt（企画書第7.5節）と決定イベントを outbox に保存する。
  - 決定イベントは Phase 8 の配送経路で Draflow に届ける。読み直しても `eventId` は変えない。
  - 決定イベントは分岐を決める情報であり、業務更新を許可する証拠ではない。
- **組織の分離。** Draflow の組織は Prood のテナントに対応する。別テナントの申請は、見ることも取り消すこともできない。

Draflow が呼ぶ `ApprovalPort`（create・query・cancel）の型と意味は、次のファイルにある。同じ版の範囲では、この型は変えない。

- [`packages/human-task/src/approval.ts`](https://github.com/TommyKammy/Draflow/blob/b937d87d7e4d868bf06940b226aa207ea27bcd3d/packages/human-task/src/approval.ts)

port の伝送方式はホストが選ぶ。Prood のワーカーでは、プロセス内でつなぐ想定である。

### P1-02　期限変更申請と適用コマンド

企画書第13.2節の手順1・4・5と、状態表のとおりに実装する。

- **申請記録。** 対象タスク、申請時の `dueOn`、申請する `dueOn`、理由、内容版、`operationId` を持つ。
  - 申請と同時に、command の結果と `dueChange.requested` イベントを outbox に保存する。
  - 申請中の内容は編集させない。変えたいときは取り消して申請し直す。
- **適用コマンド。** 1つのトランザクションで次をすべて検証してから、タスクの `dueOn` を更新する。
  - 承認記録
  - 内容版
  - タスクの現在の `dueOn` が申請時の値と一致すること
  - operation がまだ取り消されても確定してもいないこと
  - 呼び出した者の現在の権限

  更新と同時に、申請を Applied、operation を committed にし、結果と outbox を保存する。
- **拒否の区別。**
  - 申請後にタスクの期限が手で変えられていたら `stale_subject` で拒否し、申請を Stale にする。
  - 期限以外の更新で `recordVersion` だけが進んだ場合は、`stale_version` として別に扱う。
- **command の冪等性。**
  - 同じ command の再送には、版の検査より先に、保存した結果を返す。
  - 別の command でも、同じ operation を二度確定しない。
  - 保存した結果を再取得するときも、権限を検査し直す。
- **取消と確定の競合。**
  - 取消が先に確定したら、更新は拒否する。
  - 確定が先なら、取消は `alreadyCommitted` を返す。
  - どちらの場合も、承認記録は変えない。
- **申請者による取下げ。** 待っている承認申請も同じトランザクションで取り消す。期限を過ぎた申請は、取下げと同じ確定の中で期限切れにする。

### 推奨する PR の分け方

Prood の計画では、通常承認は PR 20 として計画されているが、まだ着手されていない。P1-01 は PR 20 の設計に含めることも、I1a 用の追加 PR にすることもできる（企画書第4.5節）。分け方は Prood の計画に合わせて決めてよい。順序は次を推奨する。

1. 承認方針と、承認申請の記録の拡張（P1-01 の前半）
2. 回答・期限・取消・receipt・決定イベントの outbox（P1-01 の後半）。承認記録契約の case に合格させる。
3. 期限変更申請と適用コマンド（P1-02）。業務更新契約の case に合格させる。
4. 必要なら、複数人承認（下の「段階」を参照）

## 4. 合格の基準：適合試験キット

### キットの構成

キットは `@draflow/host-conformance` である（npm には公開していない）。

- [`packages/host-conformance/src/contract.ts`](https://github.com/TommyKammy/Draflow/blob/b937d87d7e4d868bf06940b226aa207ea27bcd3d/packages/host-conformance/src/contract.ts)：ホストが実装する `ConformanceHost`、合成データの `Scene`、結果の型
- [`packages/host-conformance/src/kit.ts`](https://github.com/TommyKammy/Draflow/blob/b937d87d7e4d868bf06940b226aa207ea27bcd3d/packages/host-conformance/src/kit.ts)：`ConformanceCase`、`runConformance`、`unsupported`
- [`packages/host-conformance/src/test-host.ts`](https://github.com/TommyKammy/Draflow/blob/b937d87d7e4d868bf06940b226aa207ea27bcd3d/packages/host-conformance/src/test-host.ts)：メモリ上の最小のテスト用ホスト。契約の読み方の例として参照できる。業務用の参照実装ではない。
- 設計の経緯：Draflow の `docs/h1a-plan.md`（H1a-05）、`docs/h1b-plan.md`、`docs/adr/0003-approval-binding.md`

キットは `ConformanceHost` を通してだけホストを観測し、ホストの保存方式・ロック・ID の形には立ち入らない。Prood は、自分のアプリケーション層（use case とリポジトリ）の上にこの型を実装する。

### `ConformanceHost` の各メソッドと Prood での役割

| メソッド | Prood で当たるもの |
| --- | --- |
| `approvals(tenantId)` | Draflow に渡す `ApprovalPort`。テナントごとに作る |
| `clock` | Prood の権威時刻。試験ではキットが時計を進めるので、注入できるようにする |
| `setup()` | 新しいテナントと合成データを作る（下の「`Scene` が要求するもの」） |
| `answer` | 承認者の回答。Prood の回答画面が送る use case と同じ経路を通す |
| `cancelTask` | 権限のある利用者による task の取消 |
| `runExpiry` | 共有スケジューラの期限巡回を1回実行する |
| `receipt` | 確定済みの承認記録 |
| `decisionEvents` | テナントの outbox にある決定イベントを、確定順に返す |
| `revoke` | アカウントの無効化、またはメンバーからの除外 |
| `openOperation` | 期限変更の申請（`value` は申請する `dueOn`） |
| `execute` | 期限変更の適用コマンド |
| `cancelOperation` | 申請者による取下げ、または決定による operation の終了 |
| `edit` | タスクの直接編集。`subject` は `dueOn`、`note` は期限と無関係の項目に当たる |
| `record` | タスクの現在の状態（`recordVersion` と `subjectContentVersion`） |
| `commandResult` | 保存した command の結果を再取得する |
| `businessEvents` | 最終コマンド（`execute` と `cancelOperation`）が outbox に入れた業務イベントを、確定順に返す（企画書第9.2節の項目）。申請そのもののイベント（`openOperation` の `dueChange.requested`）は含めない |
| `faults`（任意） | 障害の注入。commit 前に止める、commit 後に応答だけを失う、承認記録の照会を一時的に失敗させる |
| `multiApproval`（任意） | 複数人承認。`setApprovers` は、方針の承認者の出どころ（ロールやグループ）を管理者として変更する操作に当たる |
| `close`（任意） | case ごとに資源を解放する |

### `Scene` が要求するもの

`setup()` は、テナントごとに次を合成データで用意する。

- **利用者。** 申請者、承認者、2人目の承認者、割当のないメンバー。別テナントとその利用者も1組用意する。
- **承認方針（7つ）。** 方針ごとに、解決される承認者の集合が決まっている。
  - `policy`：承認者1人
  - `emptyPolicy`：0人
  - `selfPolicy`：申請者自身
  - `allPolicy`：承認者2人で ALL
  - `anyPolicy`：承認者2人で ANY
  - `duplicatePolicy`：承認者を2回、2人目の承認者を1回並べた ALL（正規化すると2人）
  - `groupSelfPolicy`：承認者と申請者の ANY
- **その他。** 承認 step の ID と、申請から期限までの時間（`approvalMs`）。

H1a の水準のホストでは、ALL・ANY・重複の方針は「2人以上に解決したので拒否」の確認に使われる。そのため、方針そのものは最初から用意する。

### case の構成

`conformanceCases` には 40 件ある。

| 区分 | 件数 | 必要な機能 | 主な受入条件 |
| --- | --- | --- | --- |
| 承認記録（第7章） | 16 | 3件は `faults` | H-A01・02・03・05・06・08・10・13、X-02 |
| 複数人承認（第7.4節、H1b） | 12 | すべて `multiApproval`。1件は `faults` も | H-B01 |
| 業務更新（第9章、Phase 8.3） | 12 | 3件は `faults` | H-A01・03・05・07・08・09、X-01〜04、8.3 |

必要な機能をホストが持たない case は、failed ではなく skipped になる。ただし次の2つは、skipped のままでは P1 の完了と見なさない。

- **`faults`。** 障害境界（H-A05）は、ホストが担当する受入条件である。`faults` も実装し、該当する case を通す。
- **`multiApproval`。** 次の「段階」を参照する。

受入条件の担当は、企画書第7.9節に従う。ホスト担当の H-A01・03・06・07・09・H-B01 と、両方が担当する H-A02・05・08・10・13 のホスト側は、この結果で完了を判定する。

### 段階：H1a 水準と複数人承認

P1 は、`multiApproval` を持たない H1a 水準で完了としてよい。I1a の参照業務は1名承認である（企画書第13.2節の手順2）。

複数人承認（ALL・ANY）に対応したら、`multiApproval` を足して、残りの 12 件を通す。このときの扱いは、PO 決定（2026-12-02）に従う。

- 方式（ALL・ANY）と承認者の集合は、ホストの承認方針（`policyId`・`policyRevision`）が固定する。Draflow の port・ノード・binding は変わらない。
- 解決した集合に申請者が含まれる場合は、作成時に拒否する。

集約表は企画書第7.4節にある。

- **ALL。** 全員が承認したら承認、1人でも却下したら却下になる。
- **ANY。** 1人が承認したら承認、全員が却下したときだけ却下になる。
- **共通。** 権限を失った割当者を、母数から外さない。

### Prood の vitest で実行する例

各 case は、契約違反があれば例外を投げる関数である。どのテストランナーにも登録できる。

```ts
import { describe, it } from 'vitest';
import { conformanceCases, unsupported } from '@draflow/host-conformance';
import { openProodConformanceHost } from './prood-conformance-host.js'; // Prood が実装する

describe('Draflow host conformance', () => {
  for (const check of conformanceCases) {
    it(`${check.id} — ${check.title}`, async (ctx) => {
      const host = await openProodConformanceHost(); // case ごとに新しいホスト
      try {
        const reason = unsupported(host, check);
        if (reason) return ctx.skip(reason);
        await check.run(host);
      } finally {
        await host.close?.();
      }
    });
  }
});
```

結果を一覧で得たいときは、`runConformance(open, conformanceCases)` を使う。この関数は例外を投げない。

## 5. キットの取り込み方

> **0.3.0 から（I1b-02）：** 配送する申請の形が `operationType`・`subject`・`facts` に変わり（[I1b 計画](i1b-plan.md)の D-B3）、エージェントの変更セットの case（capability `changeSets`）が加わった。Prood は I1b-04（`5b9908a`）で 0.3.0 をローカルパッチ0件で取り込んだ。
>
> **0.2.0 から（I1a-05）：** キットは実行時の依存を持たず、承認の型も自分で export する。取り込みは、`pnpm package:check --out` が作る tarball を、ローカルパッチ0件の `.tgz` + `pnpm.overrides` で行う。手順は [I1a 計画の第6節](i1a-plan.md#キットの受け渡し)のとおり。以下は 0.1.0（P1〜I1a）の時点の記述である。

キットは `private: true` で、npm には公開していない。取り込み方は Prood 側で決めてよい。推奨と代替案は次のとおり。

- **推奨：vendor する。** Prood の `packages/vendor/` に、Nobita と同じ形で取り込む。
  - `UPSTREAM.json` に Draflow のコミットを記録する。
  - キットが `@draflow/human-task` から使うのは型だけである（`ApprovalPort`・`ApprovalCreateRequest`・`ApprovalDecision`・`ApprovalResult`）。この型は `packages/human-task/src/approval.ts` にあり、他のファイルを import しない。
  - したがって、`host-conformance` の `src` と `approval.ts` の型だけを取り込めば足りる。import の書き換えは `localPatches` に記録する。
  - 利点：Prood の CI だけで合否が出る。Draflow の版を明示して更新できる。
- **代替1：Draflow の CI で実行する。** Draflow の CI の `prood-integration` と同じく、Prood を固定コミットで checkout して実行する。Prood 側の変更が最小になる一方、Prood の CI では合否が出ない。I1a で Draflow 側に置く縦断試験も、この形になる見込みである。
- **代替2：git 依存。** キットは `workspace:*` で `@draflow/human-task` に依存している。そのため、git のサブディレクトリを依存として入れても、そのままでは解決できない。推奨しない。

キットの契約が変わる場合、Draflow は計画書（`docs/h*-plan.md`）に差分を書く。Prood は `UPSTREAM.json` のコミットを上げて追随する。

## 6. 実装上の注意

キットが失敗しやすい点を挙げる。

- **同じトランザクションで確定する組み合わせ。**
  - 終端の確定、receipt、決定イベントの outbox
  - 適用コマンドの検証、`dueOn` の更新、申請と operation の状態、command の結果、outbox
- **時刻。** Prood の権威時刻で判定する。期限ちょうどの回答は期限切れとして扱う。
- **応答を失った場合（`afterCommit`）。** 同じキーで再送されたら、保存した結果を返す。二重に適用しない。
- **拒否した場合。** 業務レコード・業務イベント・決定イベントを、どれも変えない。キットはこれを毎回確かめる。
- **割当の固定。** 作成後に承認者の出どころが変わっても、作成済みの申請の割当は変えない。新しい申請は、新しい割当を使う。
- **receipt の参照。** 呼び出し側が示した receipt の参照は、それだけでは証拠にならない。Prood は自分の承認記録で照合する。
- **業務イベントの範囲。** `openOperation` は実際の申請の use case を通すので、`dueChange.requested` も outbox に入る。キットが数えるのは最終コマンドのイベントだけなので、`businessEvents` の実装ではこれを除く。outbox そのものから外すのではない。

## 7. P1 でやらないこと

- Draflow のワーカーへの承認ノードの登録、port の接続、決定イベントの配送の結線（I1a で両方が行う）
- Rule による承認経路の選択（企画書第13.2節の手順2。I1a）
- 外部カレンダーへの反映と通知（手順6・7。I1a）
- 再割当・委任・差し戻し（H2）
- Draflow 側のコードの変更。キットの契約の変更が必要だと分かった場合は、Draflow に差分を提案する。

## 8. Prood で決める部分

キットが求めるのは、外から観測できる振る舞いだけである。次の点は、Prood の PR 20 の設計と合わせて Prood が決めてよい。

- 申請を作る API の入力の形と、Prood の既存の承認 API との関係
- 決定イベントの outbox 上の形。ただし、Draflow に届く時点では `ApprovalDecision` の項目を満たすこと。
- 承認記録の参照（`recordRef`）と receipt ID の形
- 承認方針の中での方式（ALL・ANY）の持ち方と、受信箱での途中経過の表示
- `setApprovers` に当たる管理操作

決めた結果、`ApprovalPort` の型や `ApprovalDecision` の項目を変える必要が出たら、実装を進める前に Draflow 側と合意する。I1a の接続では、変更は adapter で吸収する方針である。

## 9. 指示文（Prood の開発担当へ）

> Prood で機能拡張企画書 v0.3 の P1（P1-01、P1-02）を実装してください。目的は、Prood を Draflow 連携の業務ホストにすることです。承認記録の正本は Prood に置きます。
>
> - P1-01：既存の通常承認を拡張してください。承認方針（`policyId`・`policyRevision`）、Draflow からの冪等な作成要求、回答・期限・取消、receipt、決定イベントの outbox が対象です。
> - P1-02：タスク期限変更申請と、その適用コマンドを実装してください。`stale_subject` と `stale_version` は区別してください。
> - 合格の基準は、Draflow の適合試験キット（`@draflow/host-conformance`、Draflow `b937d87`）です。Prood の CI で、Prood の実装に対して `conformanceCases` を実行してください。対象は、`multiApproval` を必要としない case すべて（`faults` が必要なものを含む）です。SQLite と PostgreSQL の両方で通してください。
> - キットは `packages/vendor/` に Nobita と同じ形で取り込むことを推奨します。
> - 要件・キットのメソッドと Prood での役割・注意点は、Draflow の `docs/p1-handoff.md` を参照してください。
> - Draflow のコードは変更しないでください。契約の変更が必要だと判断したら、実装の前に理由と差分を報告してください。
> - PR の分け方は Prood の計画（PR 20）に合わせてください。各 PR で、通った case の ID と、skipped の case とその理由を報告してください。
