# Prood C1-P1 委託ブリーフ　キット 0.6.0 と承認の画面の表示

この文書は、C1（企画書 v0.3 の完了判定）の C1-P1 を、Prood リポジトリの開発担当に委託するためのものである。Draflow 側の成果（C1-06 のキット 0.6.0）と、Prood の画面の試験を読取専用で調べた結果（D-C1-4）をもとに、次のことをまとめる。

- Prood が実装する範囲
- 合格の基準
- 取り込むもの

**基準の版**

- Draflow main `665b872`（C1-06、#144 のマージ後）
- Prood main `a208387`（#77）
- [C1 計画](c1-plan.md)（第4節の D-C1-3・D-C1-4）
- [受入ケースの対応表](acceptance.md)

**読む人。** Prood の実装担当（エージェントを含む）と、委託する PO。最後の「指示文」は、そのまま渡せる形にした。

**PO の決定（2026-12-07）**

- **D-C1-3：** キット 0.6.0 で、ホスト担当の足りないケースを足す。対象は H-A03（目的の違う承認）、S-03（決めた時点での競合）、X-06（編集だけを許された役割は公開できない）。Prood にはその合格を依頼する。
- **D-C1-4：** 承認の画面は Prood の画面である。まず Prood の試験に、企画書第11.2節の表示があるかを確かめ、足りない分だけを依頼する。Draflow の `prood-u01.spec.mjs` は、Draflow が届ける状態（承認待ち・適用済み・外部反映待ち）だけを確かめる。

## 1. 目的と完了条件

C1-P1 の目的は2つある。

- Prood がキット 0.6.0 のすべての case に合格すること。
- 承認の画面が、企画書第11.2節の表示を人に区別して示し、それを試験で確かめること。

| Issue | 内容 | 完了条件 |
| --- | --- | --- |
| C1-P1a | キット 0.6.0 | 次の3つを満たすこと。<br>・キット 0.6.0 の 84 件すべてに、SQLite と PostgreSQL の両方で `skipped` なしで合格する。<br>・新しい3件（`business.race-same-row`・`change-set.race`・`rule-publication.editor`）も含む。<br>・tarball をローカルパッチ0件で取り込む |
| C1-P1b | 承認の画面の表示 | 第3.3節の (1)・(2)・(4) の表示を足し、Prood の試験（e2e または unit）で確かめる。(3) は第3.3節のとおり、試験を1つ足す |

C1-P1 のマージ後、Draflow は C1-P2 で次のことを行う。

- CI の Prood の固定コミットを上げる。
- `prood-integration` で、Prood に対するキット 0.6.0 を走らせる。

C1-P1a と C1-P1b は、別々の PR にしてよい。C1-P2 はキット（C1-P1a）だけを待つ。

## 2. 今の Prood（`a208387`）

### キット

- キット 0.5.0 を取り込んでいる（`packages/vendor/draflow-host-conformance-0.5.0.tgz`、`UPSTREAM.json` の Draflow のコミットは `8b866f8`）。
- Draflow 側で、0.6.0 を Prood main の複製に対して走らせた（2026-12-08）。SQLite でも PostgreSQL でも結果は同じだった。
  - 81 件が合格した。新しい `business.purpose`（H-A03）も、今のままで合格する。期限変更のコマンドは、変更セットの操作を `not_found` で拒否している。
  - 3 件が飛ばされた（`skipped`）。`races` と `prepareEditor` がないためである。

### 試験用の差し込み口

`createWorkflowApprovalUseCases` は `faultHooks`（`receiptLookup`・`beforeCommit`・`afterCommit`）を受け取る。どれも同期の呼び出しである。

### ルールの公開

- 公開できるのは、無効化されていないワークスペースの `admin` だけである（`publishRuleDefinition`）。
- メンバーは revision の一覧を読める。
- 定義の下書きを保存する場所はない。

### 承認の画面（読取専用で調べた結果）

承認の画面は、次の場所にある。

- Inbox：`packages/features/workbench/browser/index.ts`
- タスクの承認欄：`apps/web/src/task-pane/approvals-section.ts`
- 期限変更の申請欄：`apps/web/src/task-pane/due-change-section.ts`
- 委任の設定：`apps/web/src/approval-delegations-section.ts`

| 第11.2節の表示 | 今の Prood |
| --- | --- |
| 何を、どの内容版で、どの目的のために承認するか | 変更セットには、snapshot ref と変更前後の表がある（`i1b-u02-change-set.spec.ts` で確かめている）。目的は題名の違いと `data-approval-operation-type` 属性でしか分からず、ラベルがない。`subjectContentVersion` は DTO にあるが、表示していない |
| 現在の task の状態と、業務処理が適用・完了したか | 承認欄のバッジと、期限変更の状態の文言がある（`Awaiting approval` から `Due date updated and reflected to the calendar` まで）。Draflow の `prood-u01.spec.mjs` と Prood の試験で確かめている。`Approved, not applied` の文言は、画面の試験がない |
| 期限・回答済み・対象の変更・権限の失効などで操作できない理由 | Inbox は、押した後にだけ終わった理由を出す（期限切れだけ試験がある）。承認欄は、操作できないときボタンを隠すだけで、理由を出さない。対象の変更・権限の失効・担当でないことには、固有の文言がない |
| 取消の要求中と、ホストで取消が確定した状態 | Prood の取消は、その場で終わる（port の `cancel` は `canceled` か `alreadyTerminal`）。そのため、Prood の中に「要求中」の状態はない。画面には、確定した取消（`Cancelled`・`Withdrawn`）だけがある |
| キーボード・focus の復帰・ラベル・読み上げ・入力エラー・画面幅 | `role="alert"`・`role="status"`・`aria-label`・`aria-expanded` があり、Inbox・承認欄・設定に axe の WCAG AA の走査がある。承認の画面には `.focus()` の呼び出しがない（focus を戻していない）。キーボードだけで回答する試験と、狭い画面の試験がない |

## 3. 作業範囲

### 3.1　`races`（S-03）

キットのホスト（`tests/contracts/prood-conformance-host.ts`）に、`races.pauseApply()` を足す。

- **止める場所。** 次の適用を1回だけ、読んで確かめた後・書く前で止める。適用は次の2つのどちらかである。
  - `execute`（期限変更の `executeOperation`）
  - command port の `apply`（変更セットの適用）

  `pauseApply()` は `{ reached, release }` を返す。`reached` は止まったときに解決する Promise、`release()` は適用を進める。
- **キットがすること。** 止まっている間に、キットはホストの通常の呼び出しで書き込む。
  - `business.race-same-row`：同じタスクの備考を `edit` で変える。
  - `change-set.race`：変更セットの別の資源の主題を `changeSets.edit` で変える。

  キットは、書き込みが決着するか 50 ms 経つのを待ってから、`release()` を呼ぶ。
- **正しい結果は2つ。** どちらでも合格する。
  - 書き込みが先に commit し、適用が拒否される（`stale_version` または `stale_subject`）。変更セットは、どの資源も変わらない。
  - 書き込みが適用の commit を待ち、その後で `stale_version` で拒否される。

  適用と書き込みが両方 commit したら失敗になる。どちらかがエラーを投げても失敗になる。
- **差し込み口の推奨。** use case の `faultHooks` に、非同期の差し込み口を1つ足すことを推奨する。たとえば `beforeApplyWrite?: () => Promise<void>` を、適用の検査がすべて通った後、最初の書き込みの前に `await` する。キットのホストは、`pauseApply()` で次の1回だけそれを有効にする。
- **データベースごとの注意。**
  - **PostgreSQL：** 今の適用は、操作の行を `FOR UPDATE` で読んでいる。タスクの行もロックしていれば、書き込みは適用を待つ（2つめの結果）。
  - **SQLite：** 止まっている間、適用は書き込みのトランザクションを開いたままにする。そこへ同じ接続で別の書き込みが来ても、エラーにしてはいけない。待たせるか、先に commit させること。たとえば、作業単位（`uow.run`）を順に並べる。キットは 50 ms 後に `release()` するので、待たせても行き詰まらない。

### 3.2　`prepareEditor`（X-06）

キットのホストの `rulePublication` に、`prepareEditor(scene)` を足す。

- **返す人。** scene のワークスペースで、Prood がルール定義の編集を許すが、公開は許さない利用者を、`{ editor }` として返す。scene の申請者・承認者・メンバーを返してもよい。公開者（`prepare` が返す `admin`）は返さないこと。
- **どの役割を「編集者」とするか。** Prood が決める（第8節）。今の Prood には下書きの保存がない。たとえば、Rule Designer での編集とプレビューを許す役割を、編集者とする。
- **キットが確かめること。**
  - 編集者は、新しい revision、公開済みの revision の別の中身、新しい定義のどれも公開できず、`forbidden` になる。
  - `revoke` でアクセスを失った公開者も、`forbidden` になる。
  - どちらの場合も、revision は増えず、変わらない。

  今の `publishRuleDefinition` は無効化と役割を確かめているので、`prepareEditor` を足せば通るはずである。

### 3.3　承認の画面（D-C1-4、企画書第11.2節）

Inbox の承認の項目と、タスクの承認欄の両方に足す。文言と配置は Prood が決める（第8節）。

**(1) 目的と内容版。** 承認の項目に、次を表示する。

- 目的のラベル。たとえば「期限の変更」と「エージェントの変更セット」を区別する。
- 承認する内容の版：`subjectContentVersion`、変更セットなら snapshot ref。

試験では、期限変更と変更セットの両方の項目について、ラベルと版を確かめる。

**(2) 操作できない理由。** 回答できない承認を、ボタンを隠すだけにしない。押す前に、理由を見える文言で示す。少なくとも次の4つを区別する。

| 理由 | 場合 |
| --- | --- |
| 期限が来た | 期限を過ぎた |
| 回答済み | 自分（または自分の代理人）が、もう回答した |
| 対象が変わった | 申請の後で、対象の主題が変わった（`stale_subject`） |
| 担当でない・権限がない | 割当を持たない、または役割が変わってアクセスを失った |

試験では、4つのそれぞれについて、画面の文言を確かめる。画面で隠すことを認可の代わりにしてはいけない（第11.2節）。サーバの拒否は今のままにする。

**(3) 取消。**

- **Prood の中の「要求中」は要らない。** Prood の取消はその場で終わるからである。Draflow が取消を送ってから Prood が確定するまでの間（Prood に届かない、または応答が失われた間）は、Draflow の運用 API と運用画面が示す（C1-07）。示し方は次のとおり。
  - `metrics` の `approvalCancelsPending`
  - run の詳細の `approvals[].cancelState`
- **Prood が示すのは、確定した取消である。** 試験を1つ足すこと。Draflow の run の取消（adapter の `approvals.cancel`）で終わった承認が、承認欄で確定した取消として表示され、Inbox から消えることを確かめる。申請者の取り下げ（`Withdrawn`）とは区別されていること。

**(4) キーボードと focus。** 承認の画面で、次のことを確かめる試験を足す。

- キーボードだけで、Inbox の承認の項目を開き、承認・却下・差し戻しができる。
- 回答や確認ダイアログの後に、focus が失われない。次の項目か一覧の見出しに戻す。戻し先は Prood が決める。
- 回答ボタンと理由の文言が、名前つきの役割（`getByRole` の name）で読める。
- 幅 375px でも、回答ボタンと理由に届く。

**Prood に依頼しないもの。** Draflow が届ける状態（承認待ち・適用済み・外部反映待ち）の表示は、Draflow の `prood-u01.spec.mjs` が確かめている。そのため、Prood に依頼しない。

### 3.4　Draflow への影響の知らせ方

[R2-P2 の依頼書](r2-p2-prood-handoff.md)の第4節のとおり、Draflow の CI が import している Prood の入口の形を変えるときは、PR の本文に「Draflow への影響」として書くこと。

- **入口の形。** C1-P1 では、次の入口の名前・引数・戻り値の形を変えずに済むはずである。`races` と `prepareEditor` は足すだけである。
  - `createDraflowHostAdapter`
  - `openProodConformanceHost`
  - `openProodU01App`
- **画面の文言。** Draflow の `prood-u01.spec.mjs` は、期限変更の状態の次の4つの文言を確かめている。これらを変えるときも、「Draflow への影響」に書くこと。
  - `Awaiting approval`
  - `Approved, due date not yet updated`
  - `Due date updated, calendar not yet reflected`
  - `Due date updated and reflected to the calendar`

## 4. 合格の基準：キット 0.6.0

0.6.0 で足した case は次の4件である。

| case | 要るもの | 確かめること |
| --- | --- | --- |
| `business.purpose` | `changeSets` | 変更セットの承認を、期限変更の `execute` で使えない。操作で名指しすれば `not_found` か `receipt_mismatch`、受領記録で名指しすれば `receipt_mismatch` で拒否され、何も変わらない。その後、期限変更は自分の受領記録で適用できる（**今の Prood で合格**） |
| `business.race-same-row` | `races` | 第3.1節。同じタスクの備考の編集と、期限変更の適用の競合 |
| `change-set.race` | `changeSets`・`commands`・`races` | 第3.1節。変更セットの別の資源の主題の編集と、変更セットの適用の競合 |
| `rule-publication.editor` | `rulePublication`・`prepareEditor` | 第3.2節 |

- **既存の case と型。** 0.5.0 までの 80 件と、その型は変わっていない。型に足したもの（`ConformanceHost.races`・`RulePublication.prepareEditor`・型 `Races`）は、どれも任意である。
- **合格の基準。** 全 84 件が、SQLite と PostgreSQL の両方で `skipped` なしで通ることである。

## 5. 取り込むもの

I1a-05 と同じ手順で行う。

1. `packages/vendor/` の tarball を差し替える。
2. `draflow-host-conformance-UPSTREAM.json` を更新する。
3. ローカルパッチは0件にする。

| パッケージ | tarball | バイト | sha256 | 用途 |
| --- | --- | --- | --- | --- |
| `@draflow/host-conformance` 0.6.0 | `draflow-host-conformance-0.6.0.tgz` | 128,702 | `708bde1774f9298e967fa35ce9ef92336320d77fe90715b938ae6095d0335661` | 試験（devDependency） |

- **作り方。** Draflow main `665b872` で `pnpm package:check --out <dir>` を実行すると、この tarball ができる（Node 22.23.0、pnpm 10.34.9）。2回作って、同じ sha256 になることを確かめた。
- **`@draflow/rules` はそのまま。** 同じ手順で作った `draflow-rules-0.1.0.tgz` の sha256 は、取り込み済みのもの（`fae61243…`）と同じである。差し替えは要らない。
- **`UPSTREAM.json`。** Draflow のコミットとして `665b872926ae177ab844dcb99fa1c5e35159fa55`（#144）を記録する。

## 6. 実装上の注意

- **差し込み口は試験だけのもの。** `beforeApplyWrite` のような差し込み口は、キットのホストが use case に渡すときだけ有効にする。本番の組み立てでは渡さない。今の `faultHooks` と同じ扱いである。
- **止めるのは1回だけ。** `pauseApply()` が有効にするのは、次の適用の1回だけである。`release()` の後、または適用が止まらずに終わった後は、元に戻す。キットは、止まらずに終わった適用や、5 秒以内に止まらない適用を失敗として扱う。
- **検査を飛ばさない。** 止まった後も、commit のときに確かめ直すか、ロックで書き込みを待たせること。止める前に読んだ値だけで書いてはいけない（キットの試験に、それで落ちるホストがある）。
- **画面で隠すことは認可ではない。** (2) の理由の表示を足しても、サーバ側の検査（回答時の担当・権限・期限・対象の再検証）は今のまま残す。
- **既存の試験。** 承認の画面の文言を変えるときは、Prood の既存の e2e・unit と、Draflow の `prood-u01.spec.mjs`（第3.4節）の両方に注意する。

## 7. C1-P1 でやらないこと

- 定義の下書きの保存。`prepareEditor` は、今ある役割から選べば足りる。
- Prood の中の「取消の要求中」の状態。第3.3節の (3) のとおり、Draflow が示す。
- Draflow のコードの変更。キットの契約の変更が必要だと分かった場合は、実装の前に Draflow に差分を提案する。

## 8. Prood で決める部分

- 「編集者」に当たる役割（第3.2節）
- 目的のラベルと内容版の表示の文言と配置（第3.3節の (1)）
- 操作できない理由の文言（第3.3節の (2)）。4つを区別できればよい
- 回答の後の focus の戻し先（第3.3節の (4)）
- 差し込み口の名前と、SQLite での書き込みの待たせ方（第3.1節）

決めた結果、キットの型を変える必要が出たら、実装を進める前に Draflow と合意する。

## 9. 指示文（Prood の開発担当へ）

> Prood で C1-P1（キット 0.6.0 と承認の画面の表示）を実装してください。Draflow 側の C1-06 は完了しています（Draflow main `665b872`）。PO の決定は D-C1-3・D-C1-4 です。
>
> - **`races`（S-03）：** `tests/contracts/prood-conformance-host.ts` に `races.pauseApply()` を足してください。次の適用（`execute` か `apply` コマンド）を1回だけ、確かめた後・書く前で止めます。止まっている間の書き込みは、先に commit させて適用を拒否するか、適用の commit を待たせて拒否してください。両方を commit させたり、エラーにしたりしないでください。差し込み口は試験のときだけ有効にしてください。
> - **`prepareEditor`（X-06）：** `rulePublication.prepareEditor(scene)` を足してください。ルール定義の編集は許すが公開は許さない利用者を返します。どの役割にするかは Prood で決めてください。
> - **承認の画面（企画書第11.2節）：** Inbox の承認の項目とタスクの承認欄について、次のことを行ってください。
>   - 目的のラベルと内容版（`subjectContentVersion`、変更セットは snapshot ref）を表示する。
>   - 回答できない理由（期限・回答済み・対象の変更・担当でない／権限がない）を、押す前に文言で示す。
>   - Draflow の取消で終わった承認が、確定した取消として表示されることを試験する。
>   - キーボードだけで回答でき、回答の後に focus が失われず、幅 375px でも操作できることを試験する。
>
>   それぞれを Prood の試験で確かめてください。取消の「要求中」は Draflow が示すので、要りません。
> - **合格の基準：** Draflow の適合試験キット 0.6.0 の 84 件すべてです。SQLite と PostgreSQL の両方で、`skipped` なしで通してください。今の Prood は、81 件に合格し、3 件が飛ばされます。
> - **取り込み：** キット 0.6.0 の tarball を、I1a-05 と同じ手順でローカルパッチ0件で取り込んでください。sha256 は Draflow の `docs/c1-p1-handoff.md` の第5節にあります。`@draflow/rules` は差し替え不要です。
> - **参照する文書：** 要件・正しい結果・注意点は、Draflow の `docs/c1-p1-handoff.md` を参照してください。
> - **Draflow のコード：** 変更しないでください。契約の変更が必要だと判断したら、実装の前に理由と差分を報告してください。
> - **PR での報告：**
>   - 通った case の ID と、`skipped` の case とその理由
>   - 取り込んだ tarball の sha256
>   - 足した画面の表示と、それを確かめる試験
>   - 「Draflow への影響」
