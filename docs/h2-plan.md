# H2 計画　承認の個別拡張（差し戻し・再割当・委任）

対象は Draflow main `13ae3e6`（R2 の完了後）と Prood `9ac62ff`（CI の `prood-integration` の固定コミット）。機能拡張企画書 v0.3 の H2（第7.1節、第13.1節「S2 / H2」）を実装単位に分解する。

企画書は H2 を「必要性を確認した再割当、委任、差し戻し、入力タスク等」と定め、「H1a/H1b の整合性を維持する個別拡張」「実際の需要を確認した項目を個別に追加」と制約している。本書は候補ごとに、今の H1 で何が起きるか、足すと何が変わるかを示し、採る項目と形を第3節で決めた。PO は 2026-12-06 に D-H2-1〜D-H2-5 をすべて推奨案どおりに決定した（H2-00）。

H2 の到達点は次のとおり。

- **差し戻し：** 承認者が申請を申請者に戻せる。Workflow はそれを却下と区別して分岐でき、申請者の再申請は新しい operation として始まる。
- **再割当：** 承認者が不在・退職したとき、管理者が未回答の割当を別の利用者に移せる。申請を取り消して出し直さなくてよい。
- **委任：** 承認者が期間を決めて代理人を立て、代理人がその承認者の割当に回答できる。誰が誰の代理で回答したかが記録に残る。
- どの拡張でも、H1a・H1b の不変条件（終端は一度だけ、受理した回答は不変、割当は作成時に固定、自己承認の禁止、Draflow は回答を受け取らない）を保つ。

**担当の分け方。** H1b と同じく、回答・割当・集約はホストの承認記録の責務である（第7.0節、PO 決定 D1）。

| 担当 | 作業 |
| --- | --- |
| ホスト（Prood） | 3つの拡張の業務ロジック（回答の種類、割当の移動、代理の判定）と、その画面または API |
| Draflow | 差し戻しを決定イベントで区別して受け取ること。適合試験キットに3つの契約を加え、テスト用ホストで通すこと。端から端までの試験 |

Prood での完了判定は、Prood がキットに合格し、Draflow の縦断試験が Prood の上で通ることで行う。

## 1. 今の H1 で起きること

| 状況 | H1（今） | 困ること |
| --- | --- | --- |
| 申請の内容に直してほしい点がある | 承認者は却下するしかない。Workflow は却下の分岐に進み、operation は閉じる | 却下と「直せば通る」の区別が、Workflow にも記録にも残らない。申請者は一から申請し直す |
| 承認者が長期不在・退職した | 割当は作成時に固定され（第7.6節）、未回答者の失効で人数を減らさない（第7.4節）。期限切れを待つか、申請を取り消して出し直す | ALL では、1人の不在で申請全体が止まる。出し直すと、それまでの他の承認者の回答が無駄になる |
| 承認者が休暇中に、別の人に判断を任せたい | 手段がない。割当された本人だけが回答できる | 休暇のたびに、期限切れか出し直しになる |
| Workflow の途中で人に値を入力してもらう | 手段がない。承認か却下かだけを返す | 入力を伴う業務は、Workflow の外でホストが扱う |

Prood（`9ac62ff`）の承認記録にも、この3つの拡張はない。回答は `approve`・`reject` の2種類で、1つの割当に1件である（`task_approval_answers` の一意制約）。割当（`task_approval_assignees`）を作成後に変える経路もない。

## 2. 候補ごとの影響

| 候補 | Draflow への影響 | ホストへの影響 | キット |
| --- | --- | --- | --- |
| 差し戻し | 決定イベントに、却下の理由として `returned` を載せる（D-H2-2）。承認ノードの出力の数は変えない | 回答の種類を足し、集約と receipt に反映する | 新しい capability と case |
| 再割当 | なし。決定イベントも照会も変わらない | 割当の移動、権限、監査 | 新しい capability と case |
| 委任 | なし | 代理の設定、回答時の代理の判定、記録 | 新しい capability と case |
| 入力タスク | 新しい Human Task の型（新しいノード、port、wait の種類）。ADR の追加が要る | 入力の記録、フォーム、検証 | 新しい契約一式 |

差し戻しを除く2つは、H1b と同じくホストの中で完結する。Draflow の承認 port・承認ノード・binding・決定イベントは変わらない。途中の操作（割当の移動や代理の回答）では決定イベントを出さず、終端の確定で1件だけ出す。

## 3. PO の決定（2026-12-06）

PO は D-H2-1〜D-H2-5 を、すべて推奨案どおりに決定した。

| 論点 | 決定 | 退けた案 |
| --- | --- | --- |
| D-H2-1 採る項目 | 差し戻し・再割当・委任の3つを、この順に進める。入力タスクは採らない | 再割当だけを先に採る |
| D-H2-2 差し戻しの表し方 | 終端 `rejected` に理由 `reason: 'returned'` を載せる。再申請は新しい operation・task・run | 5つ目の終端と出力を足し、同じ run でやり直す（案 B）。task を `pending` のまま続ける（案 C） |
| D-H2-3 複数人承認での差し戻し | ALL でも ANY でも、1人の差し戻しで task を終える | 集約の規則に合わせ、ANY では全員の却下か差し戻しで終える |
| D-H2-4 再割当 | 管理者だけが、`pending` の task の未回答の割当を、資格のある利用者に移す。期限・ポリシー・集約方式は変えない | 承認者本人も自分の割当を回せる（転送） |
| D-H2-5 委任 | 委任する人が期間と代理人を設定する。回答した人と代理元を記録する。再委任はしない | 管理者が委任を設定する |

各論点の理由と案の比較を、以下に残す。

### D-H2-1　H2 で採る項目

- **決定：** 差し戻し・再割当・委任の3つを採り、この順に進める。入力タスクは H2 では採らない。
- **理由：**
  - **差し戻し：** 稟議でいちばん使う操作で、今は却下と区別できない。Draflow にも影響する唯一の項目なので、先に形を決める。
  - **再割当：** H1b の「人数を減らさない」規則のため、ALL では1人の不在で申請が止まる。今の回復手段は取消と出し直ししかない。
  - **委任：** 再割当で代わりがきく場面が多い。休暇などの予定された不在に限って要る。
  - **入力タスク：** 今の2つの業務（期日の変更、エージェントの変更セット）に需要がない。新しい Human Task の型になり、フォーム（Nobita、企画書第11章）との契約も要る。需要が出てから、別の計画で扱う。
- **退けた案：** 再割当だけを先に採る。Draflow の変更がなく最も小さいが、差し戻しの需要が残る。

### D-H2-2　差し戻しの表し方

- **決定（案 A）：** 差し戻しは task の終端 `rejected` の一種とし、決定に理由 `reason: 'returned'` を載せる。申請者の再申請は、新しい operation・新しい task・新しい run とする。
  - **企画書との整合：** 第7.5節は「承認対象項目が変わるときは内容 version を進め、旧 operation を無効化し、新しい申請と承認を要求する」、第7.6節は「再申請、対象変更は新しい operationId/task とする」と定めている。案 A はこのとおりである。
  - **Draflow の変更：** `ApprovalDecision` と承認ノードの出力 item（`json.approval`）に、任意の `reason` を足す。値は決まった集合（当面は `returned` だけ）で、自由文は載せない。Workflow は Rejected の出力の後に If ノードを置いて、差し戻しと却下を分ける。
  - **互換性：** 承認ノードの出力は4つのまま変わらない。`reason` がない決定は今と同じに扱う。
  - **再申請のつながり：** 前の operation と新しい operation の関係（再申請の元）は、ホストの業務記録が持つ。Draflow の run 同士はつながない。
- **案 B：** 5つ目の終端 `returned` と、承認ノードの5つ目の出力を足す。同じ run の中で、申請者の修正を待ってから承認ノードに戻る。
  - 承認ノードの出力の数が変わり、ADR 0003 の改訂が要る。今の Workflow は5つ目の出力を持たない。
  - 申請者の修正を run の途中で待つには、承認以外のホストの wait が要る。これは入力タスクと同じ仕組みで、D-H2-1 で採らない範囲に入る。
  - 1つの run が複数の operation を持つことになり、I1a の取消（operation の取消を先に確定し、run を閉じる）の形が変わる。
- **案 C：** 差し戻しても task を `pending` のまま残し、申請者が内容を直したら同じ task で承認を続ける。第7.5節の「内容が変わったら新しい申請」に反するので採らない。

### D-H2-3　複数人承認での差し戻し

- **決定：** ALL でも ANY でも、割当された承認者の1人が差し戻したら、task はその時点で `rejected`（`reason: 'returned'`）として終わる。それまでに受理した他の回答は receipt に残す。
- **理由：** 差し戻しは内容を直すよう求める操作である。直した内容は新しい申請になるので（D-H2-2）、古い内容への他の承認者の回答を待つ意味がない。
- **退けた案：** 集約の規則に合わせる。ALL では1人の差し戻しで終わり、ANY では全員が却下か差し戻しをしたときに終わる（そのうち1人でも差し戻していれば `returned`）。ANY では、1人が差し戻しても他の承認者が承認できるので、承認されたのに直すよう求められた、という状態が残る。

### D-H2-4　再割当できる人と対象

- **決定：**
  - ワークスペースの管理者（ホストの権限）だけが再割当できる。承認者が自分で他人に回すことは再割当ではなく、委任で扱う。
  - 移せるのは、`pending` の task の、まだ回答していない割当だけである。
  - 移し先は、そのワークスペースの有効な利用者で、申請者ではなく、同じ task の別の割当を持たない人に限る（自己承認と、1人が2つの割当に回答することを防ぐ）。
  - 期限（`dueAt`）、ポリシー、集約方式は変えない。
  - 移した理由、操作した人、時刻を記録し、receipt に割当の移動の履歴を残す。
- **退けた案：** 承認者本人も、自分の割当を他人に回せる（転送）。操作できる人が増えるので、権限と監査の確認が増える。

### D-H2-5　委任の形

- **決定：** 承認者（委任する人）が、期間と代理人を決めて設定する。期間中は、代理人がその承認者の割当に回答でき、記録には回答した人と、誰の代理かの両方が残る。
  - 割当は委任する人のまま変わらない。回答は1つの割当に1件で（H1 のまま）、本人と代理人のどちらかが先に回答したら、もう一方は回答できない。
  - 代理人が申請者である場合と、同じ task の別の割当を持つ場合は、代理の回答を拒否する。
  - 代理人の権限は、回答の時点で確かめる。期間外・委任の取消後・代理人の権限失効後は拒否する（第7.4節の回答時の再検証と同じ）。
  - 再委任（代理人がさらに別の人に任せること）はしない。
- **退けた案：** 管理者が委任を設定する。本人が設定できない急な不在にも使えるが、再割当と役割が重なる。

## 4. Draflow の変更（差し戻し、D-H2-2 の案 A）

| 対象 | 今 | H2 |
| --- | --- | --- |
| `ApprovalDecision`（`@draflow/human-task`） | 7項目。`parseApprovalDecision` は知らない項目を拒否するが、`NodeHost` は7項目だけを取り出してから渡す | 任意の `reason` を足す。値は `returned` だけを受け付け、`rejected` 以外の結果に付いていたら拒否する |
| `ApprovalOutcome`（`json.approval`） | `result`・`requestId`・`operationId`・`approvalStepId`・`decidedAt`・`recordRef` | 決定に `reason` があれば載せる |
| 決定イベントの受付（`NodeHost`） | 決定の7項目だけを読み、他の項目は捨てる（ADR 0003 の6） | `reason` も読む。照合と binding への記録は今のまま |
| 照会（`query`）と取消（`cancel`） | `ApprovalDecision` を返す | 同じ型なので、`reason` もそのまま流れる |
| 承認ノードの出力 | 4つ | 変えない |
| ADR 0003 | — | 3と6に `reason` を追記する |

- **展開の順序：** 今の Draflow は、決定を読むときに知っている7項目だけを取り出す（`apps/server/src/host.ts` の `readDecision`）。`reason` は拒否されずに黙って捨てられ、差し戻しはただの却下として run が進む。Prood は、Draflow の CI がこの変更を含むコミットを固定し、Prood の配備するワーカーがその Draflow になるまで、決定に `reason` を載せない。
- **業務更新の根拠にしない：** `reason` も、他の項目と同じく分岐を決める情報で、業務更新を許可する証拠ではない（第5.3節の不変条件3）。

## 5. 適合試験の契約（案）

キットを 0.5.0 にし、3つの capability を足す。どれも、持たないホストでは case が `skipped` になる。0.4.0 までの case と型は変えない。

| capability | ホストが用意するもの | 主な case |
| --- | --- | --- |
| `sendBack` | `answer` の回答の種類に `return` を足す | 単独承認での差し戻しが `rejected`・`returned` で終わり、決定イベントと receipt に理由が載る。ALL・ANY での差し戻し（D-H2-3）。終端後の差し戻しは conflict。差し戻した operation への適用コマンドは拒否される。同じ申請者の再申請は新しい operation になる |
| `reassignment` | `reassign({ tenantId, actor, requestId, from, to, reason, requestKey })`（`requestKey` は H2-03 で足した） | 管理者による移動の後、新しい担当者の回答で集約が進む。前の担当者は回答できない。回答済みの割当、終端の task、申請者・別の割当を持つ人・別ワークスペースの人への移動、管理者でない人の操作は拒否される。期限は変わらない。receipt に移動の履歴が残る。移動では決定イベントが出ない |
| `delegation` | `delegate({ tenantId, from, to, startsAt, endsAt, requestKey })` と `revokeDelegation`。代理の回答は `answer` の `onBehalfOf`（`requestKey` と `onBehalfOf` は H2-04 で決めた） | 期間中の代理の回答が委任した人の割当として数えられ、receipt に回答した人と代理元が残る。本人の回答の後の代理の回答と、その逆は拒否される。期間外・取消後・代理人の権限失効後は拒否される。代理人が申請者か別の割当を持つ場合は拒否される |

- **`Receipt` の拡張：** `decisions` の各回答に代理元（`onBehalfOf`）を、receipt に割当の移動の履歴（`reassignments`）を足す。決定イベントの `decision`（キットの `ApprovalDecision`）と `Receipt` に `reason` を足す。`AnswerInput` の `answer` に `return` を足す。
- **テスト用ホスト：** 3つの capability を持つ。持たない形でも作れるようにし、`skipped` を確かめる。

## 6. 縦断試験（案）

`apps/server/test/h2.test.mjs`。I1a・I1b・R2 と同じく、ホストをドライバーとして受け取り、キットの `ConformanceHost` だけを通して観察する。テスト用ホストで通し、H2-P1 の後に Prood の上でも通す。

- **差し戻し：** 期日の変更の Workflow に、Rejected の後で `json.approval.reason` を見る If ノードを足す。差し戻しは申請者への通知に、却下は close に進む。申請者の再申請は新しい run で始まり、承認されて適用される。差し戻した operation への適用は拒否される。
- **再割当：** ALL の承認待ちの間に、1人の割当を別の利用者に移す。新しい担当者の回答で run が承認の分岐に進み、適用される。照会期限とワーカーの再起動を挟んでも、決定は1回だけ届く。
- **委任：** 代理人の回答で run が進む。receipt に代理元が残る。

## 7. Issue 分割

1 issue = 1 delta とする。T は Draflow とテスト用ホストだけで完了する。P は Prood の作業で、受入は Draflow のキットと縦断試験である。
| ID | 変更 | 主なファイル | 受入の中心 |
| --- | --- | --- | --- |
| H2-00 | 本書の決定の記録（完了） | `docs/h2-plan.md`、`docs/adr/0003-approval-binding.md` | D-H2-1〜D-H2-5 の PO の決定が記録される。ADR 0003 に `reason` を追記する（差し戻しを採る場合） |
| H2-01 | 決定の理由 `returned`（完了） | `packages/human-task/src/approval.ts`、`node.ts`、`apps/server/src/host.ts`（決定イベントの受付） | `reason` のある決定とない決定の両方で、承認ノードが正しい出力に流れ、`json.approval.reason` が載る。知らない値、`rejected` 以外への `reason` は拒否される。H-A11・H-A12 の試験が変わらず通る |
| H2-02 | キットの差し戻しの契約（kit 0.5.0）（完了） | `packages/host-conformance/src/*`、テスト用ホスト | 第5節の `sendBack` の case。テスト用ホストが合格し、契約を破るホストを検出する |
| H2-03 | キットの再割当の契約（完了） | 同上 | 第5節の `reassignment` の case |
| H2-04 | キットの委任の契約（完了） | 同上 | 第5節の `delegation` の case |
| H2-05 | 縦断試験（完了） | `apps/server/test/h2.test.mjs`、`apps/server/test/fixtures/h2/*` | 第6節の試験がテスト用ホストで通る。Prood は capability を持つまで理由付きで `skipped` |
| H2-P1 | Prood の差し戻し・再割当・委任（依頼書：[h2-p1-handoff.md](h2-p1-handoff.md)）（完了） | Prood（承認記録、回答・割当の use case、画面または API） | キット 0.5.0 の3つの capability の case に、SQLite と PostgreSQL で合格する。依頼書と tarball で渡す |
| H2-P2 | Prood での縦断（完了） | Draflow の `prood-integration` | H2-05 の試験を Prood の上で `skipped` なしで通す。CI の Prood の固定コミットを上げる |

**順序：**
- H2-00 を最初に出す（PO の決定を記録済み）。
- H2-01 → H2-02。H2-03 と H2-04 は H2-00 の後で、H2-02 と並行してよい。
- キットは H2-02 で 0.5.0 にし、H2-03・H2-04 も同じ版に入れる。Prood には H2-02〜H2-04 のマージ後に渡す。
- H2-05 は H2-01〜H2-04 の後。H2-P1 は H2-04 の後、H2-P2 は H2-P1 と H2-05 の後。

## 8. 受入条件（案）

企画書の H-A・H-B に続けて、H2 の項目を置く。

| ID | 担当 | 検証 |
| --- | --- | --- |
| H-C01 | 両方 | 差し戻しは `rejected` と `returned` で一度だけ終わり、Workflow が却下と区別して分岐できる。差し戻した operation に業務更新は成功しない |
| H-C02 | ホスト | 再割当は管理者だけができ、未回答の割当だけを、資格のある利用者に移す。期限・ポリシー・集約方式は変わらず、移動の履歴が残る |
| H-C03 | ホスト | 代理の回答は委任した人の割当として1件だけ数えられ、期間・取消・権限失効・自己承認・二重の割当の規則を守る。回答した人と代理元が記録に残る |
| H-C04 | Draflow | 再割当と代理の回答では決定イベントが出ず、run は終端の決定で1回だけ再開する。Draflow の運用者の操作・汎用 resume・redrive で、差し戻しを承認の分岐に変えられない |
| H-C05 | Draflow | `reason` を知らない旧形式の決定と、新形式の決定の両方で、既存の Workflow と `examples/approval.json` の結果が変わらない |

## 9. H2 でやらないこと

- 入力タスクとフォームの連携（D-H2-1。需要が出てから別の計画で扱う）
- 同じ run の中での差し戻しのやり直し（D-H2-2 の案 B）
- 期限切れのときの自動エスカレーション（自動の再割当）
- 承認 step の飛ばし、後からの代決
- 再委任
- 営業時間・祝日を考えた期限の計算（企画書第7.4節のとおりホストの責務）
- 汎用の受信箱（U1）と、Draflow の回答画面（Draflow は回答を受け取らない）

## 10. 未決事項

- 差し戻しの通知の文面と、再申請の画面の形（ホストが決める）
- 委任の期間の上限と、管理者が委任を一覧・取消できるか（ホストが決める）

## 11. 実施の記録

### H2-00（決定の記録）

- **PO の決定：** 2026-12-06、D-H2-1〜D-H2-5 をすべて推奨案どおりに決定した（第3節）。
- **ADR 0003：** 第10節「決定の理由」を足し、`ApprovalDecision` と `json.approval` の任意の `reason`（当面は `returned` だけ）、受付での扱い、展開の順序を記録した。実装は H2-01 で行う。

### H2-01（決定の理由 `returned`）

- **型と検査：** `@draflow/human-task` に `ApprovalReason`（`'returned'`）と `APPROVAL_REASONS`（理由と、それが付く結果の対応）を足した。`ApprovalDecision` の `reason` は任意で、`parseApprovalDecision` は決まった値以外と、`rejected` 以外の結果に付いた `reason` を拒否する。`reason` のない決定のコピーには `reason` の key を残さない。保存した決定の文字列と照合の結果は、今までの決定で変わらない。
- **承認ノード：** 出力は4つのまま。差し戻しは `Rejected` に流れ、`json.approval.reason` に `'returned'` が入る。普通の却下には `reason` の key がない。
- **受付・照会・取消：** `NodeHost` は決定を読むとき、`@draflow/human-task` の `APPROVAL_DECISION_FIELDS`（7項目と `reason`）を使う。手元の項目の一覧はなくした。同じ申請の決定で `reason` だけが違うものは `decision_conflict`。運用の監査には結果と並べて `reason` を残す。
- **確かめたこと：** vitest 688 件（パーサーとノードの試験を追加）、サーバーの試験 344 件 pass・57 件 skip（受付・照会・取消で差し戻しを確かめる試験を追加）、`pnpm typecheck`、`pnpm package:check`。human-task のサイズは 1.8 KB gzip（予算 2 KB）。

### H2-02（キットの差し戻しの契約、kit 0.5.0）

- **型：** キットの `ApprovalDecision` に任意の `reason`（`ApprovalReason`、当面は `returned` だけ）を足した。`@draflow/human-task` の型と互換であることを `types.test.ts` で確かめる。`AnswerInput.answer` は `AnswerKind`（`approve`・`reject`・`return`）になり、`Receipt` の `decisions[].answer` も同じ型にした。`Receipt` に任意の `reason` を足した。0.4.0 までの型は、値の種類が増えただけで変わらない。
- **capability：** `sendBack`（`true`）。持たないホストでは、`needs` に `sendBack` を持つ case が `skipped` になる。
- **case（5件、`approval-record`）：**
  - `send-back.single`：単独承認の差し戻しが `rejected`・`returned` で一度だけ終わり、決定イベント・receipt・照会のすべてに理由が載る。再送は replay、同じ key の別の回答と、別の key の回答は conflict。担当でない人は拒否される。普通の却下には、どこにも `reason` がない。
  - `send-back.all`：ALL で、他の承認の前でも後でも1件の差し戻しで終わり、それまでの回答が receipt に残る（D-H2-3）。
  - `send-back.any`：ANY で、却下なら他の回答を待つところ、差し戻しはその場で終わる。却下の後の差し戻しも終わる。承認で終わった後の差し戻しは closed。
  - `send-back.after-end`：承認・期限切れ・取消の後の差し戻しは、回答済みの担当者なら conflict、それ以外は closed で、何も変えない。
  - `send-back.resubmit`：差し戻した operation は `execute` でも `apply` コマンドでも適用されない（`not_approved`）。`rejected` で閉じたあと、同じ申請者の再申請は新しい operation と新しい申請になり、承認されれば適用できる。
- **テスト用ホスト：** 既定で `sendBack` を持つ。1件の `return` で、どの方式でも `rejected`・`returned` で終わる。`createTestHost({ sendBack: false })` で持たないホストを作れ、`return` を `invalid_answer` で拒否する。
- **契約を破るホストの検出：** 差し戻しを普通の却下として扱うホスト、決定イベントから理由を落とすホスト、すべての却下に理由を付けるホスト、差し戻した operation を適用するホスト。
- **確かめたこと：** vitest 699 件（キットの試験に、`sendBack` なしでの `skipped`、契約を破るホスト4種、時計が非同期で進むホストでの全 case の合格を追加）、サーバーの試験 344 件 pass・57 件 skip、`pnpm typecheck`、`pnpm package:check`（キットの tarball だけで 71 件が通る。うち公開の5件は rules の tarball の `checkPublication` を渡して通る）。
- **Prood への引き渡し：** キット 0.5.0 は H2-03・H2-04 の case も入れてから、H2-P1 の依頼書と一緒に渡す。それまで Prood は 0.4.0 のままでよい。

### H2-03（キットの再割当の契約）

- **型：** `Reassignment`（`prepare` と `reassign`）、`ReassignInput`、`ReassignOutcome`（`moved`・`conflict`・`refused`）、`ReassignRefusal`、`ReassignmentRecord`（`from`・`to`・`actor`・`reason`・`at`）を足した。`ReassignInput` には、回答と同じく `requestKey` を持たせた。同じ key で同じ移動を送り直すと `moved`（`replayed: true`）になり、別の移動なら `conflict` になる。第5節の案になかったので、ここに記録する。
- **receipt：** `assignees` は、作成時に固定した担当者に、移動をその位置で反映したものになる。任意の `reassignments` に、移動の履歴を順に残す。移動がなければ、ないか空である。
- **拒否の理由：**
  - `forbidden`：有効な管理者でない。
  - `not_found`：申請が見つからない。
  - `closed`：終端か、期限が来ている。
  - `not_assigned`：`from` が割当を持たない。
  - `answered`：`from` が回答済み。
  - `self_approval`：`to` が申請者である。
  - `already_assigned`：`to` が別の割当を持つ。
  - `invalid_target`：`to` がそのワークスペースの有効な利用者でない。
  - `invalid_input`：理由が空である。

  どれも最終の応答で、何も変えない。
- **capability：** `reassignment`。持たないホストでは、その case が `skipped` になる。
- **case（5件、`approval-record`）：**
  - `reassignment.move`：移動の後、新しい担当者の回答で終わる。前の担当者は回答できない。移動では決定イベントが出ず、照会は `pending` のままである。receipt に担当者・回答・移動の履歴が残る。送り直しと key の衝突も確かめる。
  - `reassignment.all`：ALL で、それまでの回答を残したまま移動できる。回答済みの割当と、別の割当を持つ人への移動は拒否される。集約方式は変わらない。
  - `reassignment.refused`：管理者でない人・別ワークスペースの人・失効した管理者の操作を拒否する。割当のない人からの移動、申請者・担当者本人・別ワークスペースの人・失効した人への移動、空の理由も拒否する。拒否された移動は履歴に残らない。
  - `reassignment.ended`：承認・期限到来・取消の後は `closed` になる。
  - `reassignment.due-unchanged`：移動しても元の期限で期限切れになり、期限切れの receipt にも移動が残る。
- **テスト用ホスト：** 既定で `reassignment` を持ち、`prepare` が管理者を作る。`createTestHost({ reassignment: false })` で、持たないホストを作れる。
- **契約を破るホストの検出：** 誰でも移動できるホスト、申請者に移せるホスト、回答済みの割当を移せるホスト、receipt から履歴を落とすホスト、前の担当者の回答を受け付け続けるホスト。
- **確かめたこと：**
  - vitest 710 件（キットの試験に、`reassignment` なしでの `skipped` と、契約を破るホスト5種を追加）
  - サーバーの試験 344 件 pass・57 件 skip
  - `pnpm typecheck`
  - `pnpm package:check`（キットの tarball だけで 76 件が通る）
- **版：** キットは 0.5.0 のままである（H2-02 で上げた）。

### H2-04（キットの委任の契約）

- **型：** `Delegation`（`delegate` と `revokeDelegation`）、`DelegateInput`、`DelegateOutcome`（`delegated`・`conflict`・`refused`）、`DelegateRefusal`、`RevokeDelegationOutcome` を足した。
  - `AnswerInput` に任意の `onBehalfOf` を足した。代理人は、誰の代理で回答するかを明示する。ホストが推測しないので、本人の回答と代理の回答が混ざらない。
  - `Receipt` の各回答を `ReceiptDecision` にし、任意の `onBehalfOf` を持たせた。`actor` は回答した人、`onBehalfOf` は代理元である。
  - `DelegateInput` には `requestKey` を持たせた。同じ key で同じ委任を送り直すと、同じ `delegationId` が `replayed: true` で返る。別の委任なら `conflict` になる。
  - 第5節の案になかった `onBehalfOf` と `requestKey` を、ここに記録する。
- **委任の規則：**
  - 期間は `startsAt` を含み、`endsAt` を含まない。
  - 委任を設定できるのは、有効な利用者が自分の分だけである。代理人は、自分以外の有効な利用者に限る。
  - 取り消せるのは、設定した本人だけである。2回目の取消は `replayed: true` になる。
  - 代理の回答の時点で、期間・取消・代理人の権限を確かめる。代理人が申請者である場合と、同じ申請の別の割当を持つ場合は拒否する。
  - 割当は委任した人のまま変わらない。本人と代理人の回答は合わせて1件である。
  - 代理人がさらに委任しても、最初の承認者には届かない（再委任しない）。
- **拒否の理由：** `delegate` の拒否は `forbidden`・`invalid_target`・`invalid_period` に固定した。代理の回答の拒否は、他の回答と同じく `denied` で、理由の文字列はホストが決める。
- **capability：** `delegation`。持たないホストでは、その case が `skipped` になる。
- **case（4件、`approval-record`）：**
  - `delegation.answer`：代理の回答で申請が終わる。receipt の担当者は委任した人のままで、回答には `onBehalfOf` が載る。委任と回答の送り直し・key の衝突を確かめる。`onBehalfOf` のない代理人の回答と、代理の回答の後の本人の回答は通らない。
  - `delegation.one-answer`：ALL で、本人と代理人のどちらかが先に回答したら、もう一方は conflict になる。同じ申請の別の担当者は代理人として回答できない。
  - `delegation.period`：期間の前、期間の終わり、取消の後、代理人の権限の失効後は拒否する。拒否は申請を変えず、本人はその後も回答できる。期間と時計の進め方は、ホストの承認の期限（`scene.approvalMs`）から決める。
  - `delegation.refused`：不正な委任（別ワークスペースの人による設定、自分や別ワークスペースの人への委任、空の期間、整数でない時刻）を拒否する。本人でない人の取消と、ない ID の取消も拒否する。再委任と、申請者による代理の回答も拒否する。正しい委任は、その後も使える。
- **テスト用ホスト：** 既定で `delegation` を持つ。`createTestHost({ delegation: false })` は、`onBehalfOf` のある回答を `invalid_answer` で拒否する。`approvalMs` で承認の期限を変えられる。再割当の「回答済み」の判定は、代理の回答も代理元の回答として数えるように直した。
- **契約を破るホストの検出：**
  - 誰の代理の回答でも受け付けるホスト
  - 申請者を代理人にできるホスト
  - 委任の終わりを守らないホスト
  - 取消を守らないホスト
  - receipt から代理元を落とすホスト
  - 本人と代理人の回答を別々に数えるホスト
- **確かめたこと：**
  - vitest 722 件（キットの試験に、`delegation` なしでの `skipped`、契約を破るホスト6種、承認の期限が1分のホストでの全 case の合格を追加）
  - サーバーの試験 344 件 pass・57 件 skip
  - `pnpm typecheck`
  - `pnpm package:check`（キットの tarball だけで 80 件が通る）
- **キット 0.5.0 の完成：** 3つの capability（`sendBack`・`reassignment`・`delegation`）と case 14件がそろった。0.4.0 までの case は変わらない。型に足した項目はどれも任意で、ほかには回答の種類に `return` が増えただけである。Prood には H2-P1 の依頼書と一緒に渡す。

### H2-05（縦断試験）

- **試験：** `apps/server/test/h2.test.mjs`。I1a・I1b・R2 と同じく、ホストをドライバーとして受け取り、キットの `ConformanceHost` だけを通して観察する。Workflow は `apps/server/test/fixtures/h2/approval-flow.mjs`。承認ノードの Rejected の後に If を置き、`json.approval.reason` が `returned` かどうかで分ける。
- **差し戻し：**
  - 差し戻しは Rejected に流れ、`json.approval.reason` が `returned` になる。If から `close-returned` に進み、申請者に出し直しを知らせる。
  - 差し戻した operation は、run の外から適用しても拒否され、記録は変わらない。決定イベントは1件だけである。
  - 同じ申請者の再申請は、新しい operation・申請・run になる。承認されれば適用される。
  - 普通の却下には `reason` がなく、If から `close` に進む。
- **再割当：**
  - ALL の承認待ちで1人が承認した後、管理者が2人目の割当を別の利用者に移す。移動では決定イベントも配送も出ず、run は待ったままである。
  - ワーカーを止めている間に新しい担当者が承認する。再起動したワーカーは、照会（`approvalQueryMs`）で決定を知って run を再開する。その後に届く決定イベントは何も変えない。
  - 適用は1回だけで、receipt に担当者・回答・移動の履歴が残る。
- **委任：** 代理人が `onBehalfOf` で回答すると、run が承認の分岐に進み、適用される。receipt の担当者は委任した人のままで、回答には代理元が載る。
- **Prood：** `skipH2` を足した。Prood のホストが `sendBack`・`reassignment`・`delegation` を持つまで、理由を付けて `skipped` になる（H2-P1 の後に H2-P2 で通す）。CI の `prood-integration` では、SQLite と PostgreSQL の両方の一覧に `h2.test.mjs` を足した。
- **受入条件との対応：**
  - H-C01〜H-C03 は、ホストの側をキット（H2-02〜H2-04）で、Draflow の側を本試験で確かめる。
  - H-C04 のうち「再割当と代理の回答では決定イベントが出ず、run は終端の決定で1回だけ再開する」は本試験で確かめる。運用者の操作と redrive で、差し戻しの決定が承認の分岐に変わらないことは、H2-01 の受付の試験（`reason` だけが違う決定は `decision_conflict`）で確かめた。
  - H-C05 は H2-01 の試験で確かめた。
- **確かめたこと：**
  - `h2.test.mjs` がテスト用ホストで、SQLite と PostgreSQL 18 の両方で通る。
  - Prood（`9ac62ff`）の checkout を渡すと、理由を付けて `skipped` になる。
  - サーバーの試験 347 件 pass・60 件 skip（Prood の3件が増えた）。
  - `pnpm typecheck`。

### H2-P1 の依頼書

- **依頼書：** [h2-p1-handoff.md](h2-p1-handoff.md) にまとめた。内容は次のとおり。
  - Prood が実装する範囲：差し戻しの集約と理由、管理者による再割当、本人が設定する委任と代理の回答、キットのホスト
  - 拒否の理由
  - 合格の基準：キット 0.5.0 の 14 case と既存の 66 件
  - 「Draflow への影響」の知らせ方
  - 指示文
- **基準の版：** Draflow main `8b866f8`、Prood main `c2a10ae`。
- **tarball：** キット 0.5.0（`fa2709df…`）。2回作って、同じ sha256 になることを確かめた。`@draflow/rules` 0.1.0 は取り込み済みのものと同じ sha256 なので、差し替えは要らない。

### H2-P1（Prood、完了）

Prood #55 が `619ccf7` で main に入った（2026-12-06）。Draflow は報告を Prood の main で確かめた。

- **キット：** Prood は Draflow `8b866f8` のキット 0.5.0 を取り込んだ。tarball の sha256 は `fa2709df…`（120,625 B）で依頼書と同じ、Prood 側のパッチはない。`@draflow/rules` 0.1.0 は変わらない。
- **実装：**
  - 差し戻し：回答に `return` を足した。どの集約方式でも、1件の `return` で `rejected` と `returned` で終わる。`reason` は差し戻しのときだけ、決定イベント・`approvals.query`・`approvals.cancel`・receipt に載る。
  - 再割当：migration v32 で `task_approval_reassignments` を足した。管理者だけが、未回答の割当を移せる。期限・ポリシー・集約方式は変わらない。決定イベントと配送は出さず、監査の outbox だけに残す。
  - 委任：`approval_delegations` を足した。回答には `on_behalf_of_user_id` と `slot_user_id` を持たせ、`slot_user_id` で一意にした（依頼書の、委任した人ごとに一意にする案）。
- **Draflow への影響：** Prood の報告では、Draflow の CI が import する入口の形は変わらない。決定に `reason` が増えるのは差し戻しのときだけである。
- **キットの結果（Prood の報告）：** 80 件すべて pass、`skipped` なし。SQLite、PostgreSQL 16、PostgreSQL 18 で確かめた。
- **Prood の CI：** PR の時点では、すべて pass。main の `619ccf7` では、PostgreSQL 18 の job が1件だけ落ちた。SSE の書込み遅延の SLA 試験で、p95 114 ms が 50 ms の上限を超えた。同じ job の契約の試験 40 ファイル（キットの 80 件を含む）は通っている。H2-P1 とは関係のない、時間に依存する試験である。

### H2-P2（Prood での縦断、完了）

- **固定コミット：** CI の `prood-integration` の Prood を `9ac62ff` から `619ccf7` に上げた。
- **`9ac62ff..619ccf7` の Draflow への影響：**
  - 画面の試験 `apps/demo/test/prood-studio.spec.mjs` が壊れた。原因は H2-P1 ではなく、その前の Prood #54（`c2a10ae`、27H-2）である（`a28c310` では通ることを確かめた）。
    - #54 で、単独のルールエディタのルート（`/automation`、`/projects/:projectId/automation`）が、統合 Automation Studio（`/?project=…&view=automation`）への転送になった。Prood の説明では、Stage 4 の複合アクションや HTTP の項目を単独のエディタが落とさないためである。単独のエディタの bundle は残っているが、もう開くルートがない。
    - この変更は「Draflow への影響」として知らされなかった。[R2-P2 の依頼書](r2-p2-prood-handoff.md)の第4節の入口の一覧に、画面の試験が開くページと、`apps/server/dist/index.js` の `createApp`・`createNodeAppListener`・`mountWebShellAssets` が入っていなかったためである。一覧に足した。
  - 試験は統合 Studio 向けに書き直した。範囲は前と同じである。
    - 単独のエディタのルートが、そのプロジェクトの Automation の画面を開くこと。
    - 「In Progress に移ったら担当者を自分にする」ルールを試すと、書込みは何も起きないこと（outbox と `automation_deliveries` が変わらない）。
    - 委任して公開し、実行の結果が実行履歴（ルールの全イベントと、タスクで絞ったもの）に出ること。
    - 2つのタブで Keep と Undo を同時に押すと、片方が 200、もう片方が 409 になり、決定が1件だけ残ること。
    - ルールを止めると、停止として表示されること。
  - ボタンは前と同じくキーボードで押す。
- **確かめたこと：** Prood `619ccf7` の上で、CI の `prood-integration` と同じ組み合わせを手元で実行した。
  - node の試験：SQLite で 79 件 pass。PostgreSQL 18 では、business 系 2 件と、i1a・i1b・r2・h2・prood-worker の 77 件が pass した。`skipped` はなく、H2-05 の3件も Prood の上で両方とも通る。
  - Playwright：SQLite で7件、PostgreSQL で U-01・U-02 の5件が通る。書き直した Studio の試験は、8回続けて通る。
