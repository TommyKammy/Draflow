# Prood H2-P1 委託ブリーフ　差し戻し・再割当・委任

H2（承認の個別拡張）のうち、Prood 側の H2-P1 を Prood リポジトリの開発担当に委託するための文書である。Draflow 側の成果（H2-00〜H2-05）をもとに、Prood が実装する範囲、合格の基準、取り込むものをまとめる。

- **基準の版。**
  - Draflow main `8b866f8`（H2-05、#126 のマージ後）
  - Prood main `c2a10ae`（#54）
  - [H2 計画](h2-plan.md)
  - [ADR 0003](adr/0003-approval-binding.md) の第10節
- **読む人。** Prood の実装担当（エージェントを含む）と、委託する PO。最後の「指示文」は、そのまま渡せる形にした。
- **PO の決定（2026-12-06）。** D-H2-1〜D-H2-5。詳しくは H2 計画の第3節にある。
  - **D-H2-1：** 差し戻し・再割当・委任を、この順に採る。入力タスクは採らない。
  - **D-H2-2：** 差し戻しは、終端の `rejected` に理由 `returned` を付けて表す。再申請は新しい operation として扱う。
  - **D-H2-3：** ALL でも ANY でも、1人の差し戻しで task が終わる。
  - **D-H2-4：** 再割当は、管理者が未回答の割当を移すことに限る。
  - **D-H2-5：** 委任は、承認者本人が期間と代理人を決めて設定する。再委任はしない。

## 1. 目的と完了条件

H2-P1 の目的は、Prood の承認記録で差し戻し・再割当・委任を扱えるようにすることである。3つともホストの中で完結する。Draflow が受け取るものは、差し戻しの決定に付く理由 `returned` だけ変わる。再割当と代理の回答では、決定イベントを出さない。

| Issue | 内容 | 完了条件 |
| --- | --- | --- |
| H2-P1 | Prood の差し戻し・再割当・委任 | 次の3つを満たすこと。<br>・キット 0.5.0 の3つの capability（`sendBack`・`reassignment`・`delegation`）の 14 case に、SQLite と PostgreSQL の両方で `skipped` なしで合格する。<br>・既存の case（0.4.0 までの 66 件）も、引き続き合格する。<br>・差し戻しの決定は、決定イベント・照会・取消の応答のすべてで `reason: 'returned'` を持つ |

H2-P1 のマージ後、Draflow は H2-P2 で CI の Prood の固定コミットを上げる。そこで、H2 の縦断試験（`apps/server/test/h2.test.mjs`）を Prood の上で `skipped` なしで通す。

## 2. 今の Prood（`c2a10ae`）

- **回答の値は2種類。** `packages/domain/src/workflow-approval.ts` で、`WorkflowApprovalAnswerValue` は `"approve" | "reject"` である。集約は `aggregateApprovalAnswers` が行い、回答は use case の `answerApproval` が受け付ける。
- **1人1件の回答。** `task_approval_answers` には `answer IN ('approve','reject')` と `UNIQUE (approval_id, actor_user_id)` がある。回答の一意性は、回答した人の ID で守っている。
- **割当は固定。** `task_approval_assignees`（`approval_id`・`user_id`・`position`）は作成時に決まる。作成後に変える経路はない。
- **receipt。** `task_approval_receipts` に、`mode`・`assignees_json`・`decisions_json` を残す。
- **役割。** ワークスペースの役割は `admin`・`member`・`viewer` の3つである。
- **キット。** `packages/vendor/draflow-host-conformance-0.4.0.tgz` を取り込んでいる（ローカルパッチ0件）。66 件が SQLite と PostgreSQL で通っている。

## 3. 作業範囲

### 3.1　差し戻し（D-H2-2、D-H2-3）

- **回答の値。** 回答の値に `return` を足す。差し戻せるのは、回答できる担当者だけである（今の回答と同じ検査を通す）。
- **集約。** `return` が1件あれば、どの方式（single・all・any）でも、task をその場で `rejected` で終える。ANY で、他の人の却下がまだ揃っていなくても終える。それまでに受け付けた回答は receipt に残る。
- **決定の理由。** 差し戻しで終わった決定には、`reason: 'returned'` を付ける。次の3か所すべてに付けること。
  - outbox で届ける決定イベント（`approval.decision.committed` の `decision`）
  - adapter の `approvals.query` の `terminal`
  - adapter の `approvals.cancel` の `alreadyTerminal`

  receipt にも `reason` を残す。差し戻し以外の決定（普通の却下を含む）には、`reason` の key を置かない（`undefined` も置かない）。
- **終わった後。** 差し戻しも回答の1つである。回答済みの担当者がもう一度答えれば conflict になる。task が終わった後の回答は closed になる。今の規則のままでよい。
- **operation。** 差し戻した operation は適用しない（承認されていないので、今の `not_approved` のまま）。Draflow の run は、`close` コマンドを `reason: 'rejected'` で送って operation を閉じる。今の close の検査（task の結果が `rejected`）で受け付けられる。
- **再申請。** 同じ申請者が出し直す場合は、新しい operation・申請・run になる。差し戻した operation や task を開き直さない。

### 3.2　再割当（D-H2-4）

- **操作できる人。** そのワークスペースの、無効化されていない `admin` だけである。権限は use case の中で判定する。
- **対象。** `pending` の task の、まだ回答していない割当だけを移せる。期限が来ていれば、終わったものとして扱う。
- **移し先。** そのワークスペースの有効な利用者で、次のどちらでもない人に限る。
  - 申請者
  - 同じ task の別の割当を持つ人
- **変えないもの。** 期限（`due_at`）、ポリシー、集約方式は変えない。
- **割当の置き換え。** 割当は、その位置（`position`）のまま置き換える。receipt の `assignees` は、作成時の担当者に移動を反映した一覧になる。
- **送り直し。** 回答と同じく `requestKey` で、送り直しても二重にならないようにする。
  - 同じ key で同じ移動を送り直したら、`moved`（`replayed: true`）を返す。
  - 同じ key で別の移動を送ったら、`conflict` を返す。
- **履歴。** 移動ごとに `from`・`to`・`actor`・`reason`・`at`（Prood の権威時刻）を記録する。receipt の `reassignments` に順に残す。移動がなければ、空か、なくてよい。理由が空の移動は受け付けない。
- **Draflow には知らせない。** 移動では決定イベントも配送も出さない。Draflow の run は、終端の決定まで待ち続ける。
- **拒否の理由。** キットが値を確かめる。どれも最終の応答で、何も変えない。

| 理由 | 場合 |
| --- | --- |
| `forbidden` | 操作した人が、有効な `admin` ではない |
| `not_found` | 申請が見つからない |
| `closed` | task が終わっているか、期限が来ている |
| `not_assigned` | `from` が割当を持たない |
| `answered` | `from` がもう回答している（代理人の回答を含む） |
| `self_approval` | `to` が申請者である |
| `already_assigned` | `to` が同じ task の別の割当を持つ |
| `invalid_target` | `to` がそのワークスペースの有効な利用者ではない |
| `invalid_input` | 理由が空である |

### 3.3　委任（D-H2-5）

- **設定。** 承認者本人が、自分の分だけを設定する。
  - 入力は、代理人・開始時刻（`startsAt`、この時刻を含む）・終了時刻（`endsAt`、この時刻を含まない）・`requestKey` である。時刻はミリ秒の整数で、開始は終了より前にする。
  - 代理人は、そのワークスペースの、自分以外の有効な利用者に限る。
  - 同じ key で同じ委任を送り直したら、同じ `delegationId` を `replayed: true` で返す。別の委任なら `conflict` を返す。
  - 設定の拒否の理由は、`forbidden`（設定する人が有効な利用者でない）・`invalid_target`・`invalid_period` の3つである。
- **取消。** 取り消せるのは、設定した本人だけである。2回目の取消は `revoked`（`replayed: true`）を返す。本人以外の取消は `forbidden`、ない ID は `not_found` を返す。
- **代理の回答。** 代理人は回答に `onBehalfOf`（代理元の利用者）を付ける。Prood が代理元を推測してはいけない。`onBehalfOf` のない代理人の回答は、本人の回答として扱う。代理人は割当を持たないので拒否される。
- **回答の時点での検査。** 代理の回答を受け付ける時点で、次をすべて確かめる。1つでも満たさなければ `denied` を返す。理由の文字列は Prood が決めてよい。
  - `onBehalfOf` の人が、その task の割当を持つ。
  - 代理元から代理人への委任が、今の時刻で有効である（期間の中で、取り消されていない）。
  - 代理人が、有効な利用者である（第7.4節の回答時の再検証と同じ）。
  - 代理人が、申請者ではない。
  - 代理人が、同じ task の別の割当を持たない。
- **回答は1件。** 割当は代理元のまま変わらない。本人と代理人の回答は合わせて1件で、どちらかが先に回答したら、もう一方は conflict になる。
  - 今の `UNIQUE (approval_id, actor_user_id)` だけでは、この規則を守れない。
  - たとえば `on_behalf_of_user_id` 列を足し、一意性を「誰の割当への回答か」（`COALESCE(on_behalf_of_user_id, actor_user_id)`）で守ることを推奨する。
- **receipt。** 回答した人（`actor`）と代理元（`onBehalfOf`）の両方を残す。本人の回答には `onBehalfOf` を置かない。
- **再委任はしない。** A が B に、B が C に委任していても、C は A の代理として回答できない。委任は、代理元から代理人への1段だけを見る。
- **Draflow には知らせない。** 代理の回答で task が終われば、今と同じく決定イベントを1件出す。終わらなければ何も出さない。

### 3.4　キットのホスト

`tests/contracts/prood-conformance-host.ts` に、次を足す。キットは Prood の保存先に直接触らず、この呼び出しだけを使う。

| 項目 | Prood での役割 |
| --- | --- |
| `sendBack: true` | `answer` が `answer: 'return'` を 3.1 のとおりに扱う |
| `answer` の `onBehalfOf` | 3.3 の代理の回答として渡す |
| `reassignment.prepare(scene)` | scene のワークスペースに有効な `admin` を1人用意し、`{ admin }` を返す。その人には、どの割当も持たせない。scene の他の利用者（申請者・承認者・メンバー）は `admin` にしない |
| `reassignment.reassign({ tenantId, actor, requestId, from, to, reason, requestKey })` | 3.2 の use case を通す。結果は `{ status: 'moved', replayed }`・`{ status: 'conflict' }`・`{ status: 'refused', reason }` のどれか |
| `delegation.delegate({ tenantId, from, to, startsAt, endsAt, requestKey })` | 3.3 の設定を通す。結果は `{ status: 'delegated', delegationId, replayed }`・`{ status: 'conflict' }`・`{ status: 'refused', reason }` のどれか |
| `delegation.revokeDelegation({ tenantId, actor, delegationId })` | 3.3 の取消を通す。結果は `{ status: 'revoked', replayed }` か `{ status: 'refused', reason }` |
| `receipt` | `reason`・`reassignments`・各回答の `onBehalfOf` を、3.1〜3.3 のとおりに返す |

- **時刻。** 時刻は、キットが `clock.advance` で進める Prood の権威時刻で比べる。委任の期間、再割当の `at`、期限の判定のすべてで同じ時計を使う。
- **期限と時計の進め方。** 一部の case は、`scene.approvalMs`（Prood が返す承認の期限）から時計の進め方を決める。期限が短くても通る。

### 3.5　Draflow への影響の知らせ方

[R2-P2 の依頼書](r2-p2-prood-handoff.md)の第4節のとおり、Draflow の CI が import している Prood の入口の形を変えるときは、PR の本文に「Draflow への影響」として書くこと。

- **入口の形を変えずに済むはずの箇所。** H2-P1 では、次の入口の名前・引数・戻り値の形を変えずに済むはずである。
  - `createDraflowHostAdapter`
  - `openProodConformanceHost`
  - `openProodU01App`
- **戻り値の中身が変わる箇所。** `approvals.query`・`approvals.cancel` と、配送する決定イベントの `decision` には、差し戻しのときだけ `reason` が増える。これも「Draflow への影響」に書くこと。
- **理由を受け取れる Draflow の版。**
  - `reason` を受け付けるのは、Draflow main の H2-01（#122、`3ecbd04`）以降である。
  - それより前の Draflow は、決定を読むときに `reason` を黙って落とす。差し戻しが普通の却下として届き、エラーにはならない。
  - Draflow の CI は H2-01 より後の main で Prood を試すので、H2-P1 で `reason` を送ってよい。

## 4. 合格の基準：キット 0.5.0

| case | 確かめること |
| --- | --- |
| `send-back.single` | 単独承認の差し戻しが `rejected`・`returned` で一度だけ終わる。決定イベント・receipt・照会のすべてに理由が載る。再送は replay、同じ key の別の回答と別の key の回答は conflict になる。担当でない人は拒否される。普通の却下には、どこにも `reason` がない |
| `send-back.all` | ALL で、他の承認の前でも後でも、1件の差し戻しで終わる。それまでの回答は receipt に残る |
| `send-back.any` | ANY で、差し戻しはその場で終わる（却下なら他の回答を待つ）。却下の後の差し戻しでも終わる。承認で終わった後の差し戻しは closed になる |
| `send-back.after-end` | 承認・期限切れ・取消の後の差し戻しは、回答済みの担当者なら conflict、それ以外は closed になり、何も変えない |
| `send-back.resubmit` | 差し戻した operation は `execute` でも `apply` コマンドでも適用されない（`not_approved`）。`rejected` で閉じた後、同じ申請者の再申請は新しい operation と申請になる。それが承認されれば適用できる |
| `reassignment.move` | 移動の後、新しい担当者の回答で終わり、前の担当者は回答できない。移動では決定イベントが出ず、照会は `pending` のままである。receipt に担当者・回答・移動の履歴が残る。送り直しと key の衝突も確かめる |
| `reassignment.all` | ALL で、それまでの回答を残したまま移動できる。回答済みの割当と、別の割当を持つ人への移動は拒否される |
| `reassignment.refused` | 3.2 の拒否の理由を、1つずつ確かめる。拒否された移動は履歴に残らない |
| `reassignment.ended` | 承認・期限到来・取消の後は `closed` になる |
| `reassignment.due-unchanged` | 移動しても、元の期限で期限切れになる。期限切れの receipt にも移動が残る |
| `delegation.answer` | 代理の回答で task が終わる。receipt の担当者は代理元のままで、回答に `onBehalfOf` が載る。委任と回答の送り直し・key の衝突も確かめる |
| `delegation.one-answer` | ALL で、本人と代理人のどちらかが先に回答したら、もう一方は conflict になる。同じ task の別の担当者は代理人として回答できない |
| `delegation.period` | 期間の前、期間の終わり、取消の後、代理人の権限の失効後は拒否される。拒否は task を変えず、本人はその後も回答できる |
| `delegation.refused` | 不正な委任（別ワークスペースの人による設定、自分や別ワークスペースの人への委任、空の期間、整数でない時刻）を拒否する。本人以外の取消と、ない ID の取消も拒否する。再委任と、申請者による代理の回答も拒否する |

- **既存の case と型。** 0.4.0 までの 66 件と、その型は変わっていない。型に足した項目はどれも任意である。ほかには、回答の種類に `return` が増えただけである。
- **能力がない場合。** 3つの capability のどれかがないホストでは、その case が `skipped` になる。合格の基準は、全 80 件が `skipped` なしで通ることである。

## 5. 取り込むもの

I1a-05 と同じ手順で行う。

1. `packages/vendor/` の tarball を差し替える。
2. `draflow-host-conformance-UPSTREAM.json` を更新する。
3. ローカルパッチは0件にする。

| パッケージ | tarball | バイト | sha256 | 用途 |
| --- | --- | --- | --- | --- |
| `@draflow/host-conformance` 0.5.0 | `draflow-host-conformance-0.5.0.tgz` | 120,625 | `fa2709df93106f9595ae2413aac9971683ac690e9e4832481422ecd815766b11` | 試験（devDependency） |

- **作り方。** Draflow main `8b866f8` で `pnpm package:check --out <dir>` を実行すると、この tarball ができる（Node 22.23.0、pnpm 10.34.9）。2回作って、同じ sha256 になることを確かめた。
- **`@draflow/rules` はそのまま。** 同じ手順で作った `draflow-rules-0.1.0.tgz` の sha256 は、取り込み済みのもの（`fae61243…`）と同じである。差し替えは要らない。
- **`UPSTREAM.json`。** Draflow のコミットとして `8b866f8` を記録する。

## 6. 実装上の注意

- **1つの commit にまとめる。** 回答・集約・終端・receipt・決定イベントの outbox への積み込みは、今と同じく1つの commit にまとめる。再割当と委任の設定・取消も、検査と保存を1つの commit にする。
- **回答と再割当の競合。** 同じ task への回答と再割当が同時に来ても、検査と書き込みの間に状態が変わらないようにする。たとえば、承認記録の行をロックする。キットの case は1つずつ順に呼ぶが、Prood のワーカーや画面からは同時に来うる。
- **`reason` の key。** 差し戻し以外の決定には、`reason` の key を置かない。キットは `'reason' in decision` が偽であることを確かめる。`onBehalfOf`・`reassignments` も、なければ key を置かないか、`reassignments` は空の配列にする。
- **既存の決定は変えない。** H2-P1 より前に終わった決定とその receipt には、何も足さない。保存した決定と、配送済みの決定イベントの内容も変えない。
- **期限を延ばさない。** 再割当でも代理の回答でも、`due_at` は変えない。
- **監査。** 再割当と、委任の設定・取消は、Prood の通常の監査ログにも残すことを推奨する。

## 7. H2-P1 でやらないこと

- 入力タスク（D-H2-1）。
- 再委任と、管理者による委任の設定（D-H2-5 で採らなかった案）。
- 承認者本人による転送（D-H2-4 で採らなかった案）。
- Draflow のコードの変更。キットの契約の変更が必要だと分かった場合は、実装の前に Draflow に差分を提案する。

## 8. Prood で決める部分

- 差し戻し・再割当・委任の画面や API の形（キットのホストの経路は必要。利用者向けの入口をどこに置くか）
- 差し戻しの通知の文面と、再申請の画面の形
- 委任の期間の上限と、管理者が委任を一覧・取消できるか
- 代理の回答の `denied` の理由の文字列
- 監査ログの形

決めた結果、キットの型を変える必要が出たら、実装を進める前に Draflow と合意する。

## 9. 指示文（Prood の開発担当へ）

> Prood で H2-P1（差し戻し・再割当・委任）を実装してください。Draflow 側の H2-00〜H2-05 は完了しています（Draflow main `8b866f8`）。PO の決定は D-H2-1〜D-H2-5 です。
>
> - **差し戻し：** 回答の値に `return` を足してください。1件の差し戻しで、どの方式でも task を `rejected` で終えてください。その決定には `reason: 'returned'` を付けてください。決定イベント・adapter の照会・取消の応答・receipt のすべてに付け、差し戻し以外の決定には `reason` の key を置かないでください。再申請は新しい operation にしてください。
> - **再割当：** 有効なワークスペースの `admin` だけが、`pending` の task の未回答の割当を、資格のある利用者に移せるようにしてください。期限・ポリシー・集約方式は変えず、移動の履歴を receipt に残してください。決定イベントは出さないでください。
> - **委任：** 承認者本人が、期間と代理人を設定・取消できるようにしてください。代理人は `onBehalfOf` を付けて回答します。期間・取消・代理人の権限・申請者でないこと・別の割当を持たないことを、回答の時点で確かめてください。本人と代理人の回答は合わせて1件にし、receipt に回答した人と代理元の両方を残してください。再委任はしないでください。
> - **キットのホスト：** `tests/contracts/prood-conformance-host.ts` に `sendBack`・`reassignment`・`delegation` を足してください。
> - **合格の基準：** Draflow の適合試験キット 0.5.0 の 14 case と、既存の 66 件すべてです。SQLite と PostgreSQL の両方で、`skipped` なしで通してください。
> - **取り込み：** キット 0.5.0 の tarball を、I1a-05 と同じ手順でローカルパッチ0件で取り込んでください。sha256 は Draflow の `docs/h2-p1-handoff.md` の第5節にあります。`@draflow/rules` は差し替え不要です。
> - **参照する文書：** 要件・拒否の理由・キットのメソッドと Prood での役割・注意点は、Draflow の `docs/h2-p1-handoff.md` を参照してください。
> - **Draflow のコード：** 変更しないでください。契約の変更が必要だと判断したら、実装の前に理由と差分を報告してください。
> - **PR での報告：**
>   - 通った case の ID と、`skipped` の case とその理由
>   - 取り込んだ tarball の sha256
>   - 「Draflow への影響」（決定に `reason` が増えることを含む）
